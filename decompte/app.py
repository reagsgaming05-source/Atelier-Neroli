"""Serveur local (FastAPI) : interface web + API JSON. Aucune donnée ne quitte le poste."""
from __future__ import annotations

import asyncio
import datetime as dt
import gc
import hmac
import json
import logging
import os
import re
import shutil
import time
import unicodedata
import urllib.parse
import uuid
from pathlib import Path

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles

from . import __version__
from .analyse import analyse_pdf
from .excel import build_workbook, output_filename
from typing import get_args

from .models import RUBRIQUES_CAMP, RUBRIQUES_COURSE, Dossier, PieceMode
from .ocr import TESSERACT_CMD, app_dir, tesseract_available
from .rules import NON_REMBOURSABLES, compute_rows, compute_total

log = logging.getLogger(__name__)

BASE_DIR = Path(__file__).parent
STATIC_DIR = BASE_DIR / "static"
DATA_DIR = Path(os.environ.get("DECOMPTE_DATA", app_dir() / "data"))

# Sans les pages de documentation automatiques (/docs, /redoc) : elles chargent leurs scripts et
# leurs polices sur Internet, et rien ici ne sort du PC.
app = FastAPI(title="Décompte DGEO", version=__version__, docs_url=None, redoc_url=None, openapi_url=None)
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")

# Le serveur n'écoute que ce poste (127.0.0.1), mais « ce poste » ne veut pas dire « la bonne
# personne » : une page web ouverte dans le navigateur peut faire pointer son propre nom de
# domaine sur 127.0.0.1 et lire nos réponses (les dossiers, leurs pages scannées). Deux gardes :
#  - le nom d'hôte demandé doit être ce poste — une page venue d'ailleurs porte toujours le sien ;
#  - lancé par Compta Blonay, qui tire un jeton au hasard à chaque démarrage (DECOMPTE_JETON),
#    seul qui présente ce jeton est servi : ni un autre programme, ni une autre session du PC.
HOTE_LOCAL = re.compile(r"^(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?$", re.IGNORECASE)
JETON = os.environ.get("DECOMPTE_JETON", "")
EN_TETE_JETON = "x-compta-jeton"
# Avant de présenter son jeton, Compta Blonay veut savoir à QUI il parle : un autre programme du
# poste a pu prendre le port. Il envoie un défi tiré au hasard ; seul qui connaît le jeton sait y
# répondre (HMAC), et le jeton lui-même ne circule pas tant que la preuve n'est pas faite.
DEFI = re.compile(r"^[0-9a-f]{32,128}$")


def preuve(defi: str) -> str | None:
    """La réponse au défi de Compta Blonay, ou None (pas de jeton, défi mal formé)."""
    if not JETON or not isinstance(defi, str) or not DEFI.match(defi):
        return None
    return hmac.new(JETON.encode(), b"sante:" + defi.encode(), "sha256").hexdigest()


@app.middleware("http")
async def garde_locale(request: Request, call_next):
    if not HOTE_LOCAL.match(request.headers.get("host", "")):
        return Response("Décompte DGEO ne répond qu'à ce poste.", status_code=403, media_type="text/plain; charset=utf-8")
    if JETON and not hmac.compare_digest(request.headers.get(EN_TETE_JETON, "").encode(), JETON.encode()):
        # la seule réponse donnée sans jeton : la preuve d'identité, et rien d'autre
        if request.url.path == "/api/health":
            reponse = preuve(request.query_params.get("defi", ""))
            if reponse:
                return Response(json.dumps({"preuve": reponse}), media_type="application/json")
        return Response("Décompte DGEO ne répond qu'à Compta Blonay.", status_code=403, media_type="text/plain; charset=utf-8")
    return await call_next(request)

_dossiers: dict[str, Dossier] = {}


def public(dossier: Dossier) -> dict:
    """Représentation envoyée à l'interface (sans les milliers de mots OCR)."""
    data = dossier.model_dump()
    data["pages"] = [
        {
            "number": p.number, "width": p.width, "height": p.height, "kind": p.kind,
            "rotation": p.rotation, "source": p.source, "url": f"/api/pages/{dossier.id}/{p.number}",
        }
        for p in dossier.pages
    ]
    data["effectifs_calc"] = {
        "titres": dossier.effectifs.titres, "non_titres": dossier.effectifs.non_titres, "total": dossier.effectifs.total,
    }
    # Les rubriques de chaque type partent d'ici, avec le dossier : la page en avait une copie
    # écrite à la main, sans « Nourriture » pour la course, et affichait « Transport » là où
    # l'Excel écrivait « Nourriture ».
    data["rubriques"] = {"course": list(RUBRIQUES_COURSE), "camp": list(RUBRIQUES_CAMP)}
    # de même, les calculs possibles d'une pièce (la page n'avait pas « entier »)
    data["modes"] = list(get_args(PieceMode))
    # de même, pourquoi un reçu de carte, un récépissé ou un taux de change n'est pas compté
    data["motifs_exclusion"] = dict(NON_REMBOURSABLES)
    return data


def _from_client(payload: dict) -> Dossier:
    payload = dict(payload)
    payload["pages"] = []  # les mots ne sont pas renvoyés par le client
    payload.pop("effectifs_calc", None)
    payload.pop("rubriques", None)
    payload.pop("modes", None)
    payload.pop("motifs_exclusion", None)
    return Dossier.model_validate(payload)


@app.get("/")
def index() -> FileResponse:
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/api/health")
def health() -> dict:
    return {"version": __version__, "tesseract": tesseract_available(), "tesseract_cmd": TESSERACT_CMD, "data_dir": str(DATA_DIR)}


# Où en est la lecture d'un dossier : { clé donnée par la page : { page, pages, secondes } }.
# 85 pages, c'est plusieurs minutes : la page ne disait que « quelques secondes par page », sans
# savoir s'il en restait une ou cinquante.
_progression: dict[str, dict] = {}
SUIVI_RE = re.compile(r"^[0-9a-z]{6,32}$")


def message_lecture(exc: Exception) -> str:
    """Ce que la personne lit quand la lecture échoue. « Tesseract process timeout » s'affichait
    tel quel, après huit minutes d'attente sur un dossier de 85 pages : rien ne disait pourquoi,
    ni quoi faire. Le détail technique reste dans decompte.log."""
    texte = str(exc)
    if "timeout" in texte.lower():
        return ("La lecture d'une page a pris plus de deux minutes et a été abandonnée : le PC était sans doute très occupé. "
                "Fermez les autres programmes, puis « Réessayer avec le même fichier ».")
    if "tesseract" in texte.lower():
        return f"Le lecteur des scans (Tesseract) a échoué : {texte}"
    return f"Analyse impossible : {texte}"


@app.get("/api/analyse/progression/{cle}")
def progression(cle: str) -> dict:
    return _progression.get(cle) or {"page": 0, "pages": 0, "secondes": 0}


@app.post("/api/analyse")
async def analyse(file: UploadFile = File(...), type_activite: str | None = Form(None), suivi: str | None = Form(None)) -> dict:
    if not (file.filename or "").lower().endswith(".pdf"):
        raise HTTPException(400, "Le fichier doit être un PDF.")
    cle = suivi if suivi and SUIVI_RE.match(suivi) else None
    debut = time.monotonic()

    def avancer(page: int, pages: int) -> None:
        if cle:
            _progression[cle] = {"page": page, "pages": pages, "secondes": round(time.monotonic() - debut, 1)}

    dossier_id = uuid.uuid4().hex[:12]
    work = DATA_DIR / dossier_id
    work.mkdir(parents=True, exist_ok=True)
    pdf_path = work / "source.pdf"
    # Un PDF, vraiment : le nom ne suffit pas (une page web renommée « x.pdf » était ouverte par un
    # autre lecteur que celui des PDF). Et de taille raisonnable : le fichier est recopié par
    # morceaux, on s'arrête au-delà de la limite au lieu de remplir le disque.
    taille = 0
    trop = False
    with pdf_path.open("wb") as fh:
        while True:
            bloc = file.file.read(1024 * 1024)
            if not bloc:
                break
            taille += len(bloc)
            if taille > PDF_MAX:
                trop = True
                break
            fh.write(bloc)
    if trop:
        shutil.rmtree(work, ignore_errors=True)
        raise HTTPException(413, f"Ce fichier est trop gros (plus de {PDF_MAX // (1024 * 1024)} Mo) : scannez le dossier en plusieurs fois.")
    with pdf_path.open("rb") as fh:
        if b"%PDF-" not in fh.read(1024):
            fh.close()
            shutil.rmtree(work, ignore_errors=True)
            raise HTTPException(400, "Ce fichier n'est pas un PDF, malgré son nom.")
    try:
        dossier = await run_in_threadpool(
            analyse_pdf,
            pdf_path,
            work / "pages",
            dossier_id,
            file.filename or "",
            progress=avancer,
            type_activite=type_activite if type_activite in ("course", "camp") else None,
        )
    except Exception as exc:  # noqa: BLE001 — on veut remonter le message à l'écran
        log.exception("analyse impossible")
        # rien de ce dossier ne reste sur le PC : ni le scan, ni les pages déjà rendues
        # (Windows peut tenir un fichier un instant après l'échec : on insiste un peu)
        for _ in range(5):
            shutil.rmtree(work, ignore_errors=True)
            if not work.exists():
                break
            gc.collect()
            await asyncio.sleep(0.2)
        else:
            log.warning("dossier de travail non retiré après l'échec : %s", work.name)
        raise HTTPException(500, message_lecture(exc)) from exc
    finally:
        if cle:
            _progression.pop(cle, None)
    _dossiers[dossier_id] = dossier
    data = public(dossier)
    # gardé tout de suite : même si la fenêtre se ferme avant la première correction, le
    # dossier analysé se reprend sans refaire la lecture
    _ecrire_etat(work / ETAT, {"version": 1, "dossier": data, "auto_rows": data["rows"], "retouches": {}})
    return data


# ---------------------------------------------------------------------------
# Décomptes en cours : gardés sur ce PC, repris plus tard
# ---------------------------------------------------------------------------
# Effectifs, corrections de pièces et retouches n'existaient que dans la page : fermer Compta
# Blonay, recharger ou déposer un autre PDF les perdait sans un mot, et il fallait tout refaire.
# La page envoie son état à chaque modification ; il est rangé à côté du PDF analysé.

ETAT = "etat.json"
PDF_MAX = 300 * 1024 * 1024  # un dossier scanné de cent pages pèse quelques dizaines de Mo
ID_RE = re.compile(r"^[0-9a-f]{12}$")  # identifiant donné à l'analyse (uuid4().hex[:12])
ETAT_MAX = 8 * 1024 * 1024


def _etat_path(dossier_id: str) -> Path:
    """Fichier d'état d'un dossier analysé sur ce PC ; rien d'autre (ni chemin, ni dossier inventé)."""
    if not ID_RE.match(dossier_id) or not (DATA_DIR / dossier_id).is_dir():
        raise HTTPException(404, "Dossier inconnu")
    return DATA_DIR / dossier_id / ETAT


def _ecrire_etat(path: Path, etat: dict) -> str:
    etat = dict(etat, enregistre=dt.datetime.now().isoformat(timespec="seconds"))
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(etat, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, path)  # jamais un fichier à moitié écrit si le PC s'éteint
    return etat["enregistre"]


@app.get("/api/dossiers")
def dossiers_en_cours() -> list[dict]:
    """Décomptes gardés sur ce PC, le plus récent d'abord (pour « Reprendre »).

    Tous, et pas seulement les douze derniers : à une vingtaine de décomptes par an, celui d'il y
    a six mois sortait de la liste, et il ne restait plus aucun moyen de le rouvrir pour le
    corriger (le PDF analysé et l'état étaient pourtant encore sur le disque). Chacun dit aussi
    si son fichier Excel a été créé, et pour quel total."""
    out = []
    for f in DATA_DIR.glob(f"*/{ETAT}"):
        if not ID_RE.match(f.parent.name):
            continue
        try:
            etat = json.loads(f.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        d = etat.get("dossier") if isinstance(etat, dict) else None
        if not isinstance(d, dict):
            continue
        out.append({
            "id": f.parent.name, "numero": d.get("numero") or "", "filename": d.get("filename") or "",
            "type_activite": d.get("type_activite") or "course", "activite": d.get("activite") or "",
            "classe": d.get("classe") or "", "total": d.get("total"), "enregistre": etat.get("enregistre") or "",
            "date_debut": d.get("date_debut") or "", "enseignant": d.get("enseignant") or "",
            "excel": _excel_resume(etat.get("excel")),
        })
    out.sort(key=lambda x: x["enregistre"], reverse=True)
    return out


def _excel_resume(excel) -> dict | None:
    """Le fichier Excel créé pour ce décompte (nom, quand, total), tel que la page l'a noté."""
    if not isinstance(excel, dict):
        return None
    return {"nom": str(excel.get("nom") or "")[:200], "quand": str(excel.get("quand") or "")[:40], "total": excel.get("total")}


@app.get("/api/dossiers/{dossier_id}")
def dossier_en_cours(dossier_id: str) -> Response:
    path = _etat_path(dossier_id)
    if not path.exists():
        raise HTTPException(404, "Aucun décompte gardé pour ce dossier")
    return Response(content=path.read_bytes(), media_type="application/json")


@app.post("/api/dossiers/{dossier_id}")
async def garder_dossier(dossier_id: str, request: Request) -> dict:
    # corps lu tel quel : en quittant la page, navigator.sendBeacon l'envoie en texte brut
    path = _etat_path(dossier_id)
    body = await request.body()
    if len(body) > ETAT_MAX:
        raise HTTPException(413, "État du décompte trop volumineux")
    try:
        etat = json.loads(body.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as exc:
        raise HTTPException(400, "État du décompte illisible") from exc
    d = etat.get("dossier") if isinstance(etat, dict) else None
    if not isinstance(d, dict) or d.get("id") != dossier_id:
        raise HTTPException(400, "État d'un autre dossier")
    return {"enregistre": _ecrire_etat(path, etat)}


@app.delete("/api/dossiers/{dossier_id}")
def oublier_dossier(dossier_id: str) -> dict:
    """Retire un décompte de la liste « Reprendre » ; le PDF analysé reste dans data/."""
    path = _etat_path(dossier_id)
    if path.exists():
        path.unlink()
    return {"ok": True}


@app.post("/api/recompute")
def recompute(payload: dict) -> dict:
    dossier = _from_client(payload)
    compute_rows(dossier)
    stored = _dossiers.get(dossier.id)
    if stored is not None:
        dossier.pages = stored.pages
    return public(dossier)


@app.post("/api/total")
def total(payload: dict) -> dict:
    """Total arrondi pour des lignes éventuellement modifiées à la main."""
    dossier = _from_client(payload)
    return {"total": compute_total(dossier)}


@app.post("/api/excel")
def excel(payload: dict) -> Response:
    dossier = _from_client(payload)
    dossier.total = compute_total(dossier)
    data = build_workbook(dossier)
    name = output_filename(dossier)
    # L'en-tête HTTP ne sait écrire que du latin-1 : un nom d'enseignant ou de fichier avec une
    # lettre hors de cet alphabet (ł, ě, ş) faisait échouer l'export en erreur 500. On donne donc
    # une version simplifiée en filename, et le nom complet en filename* (RFC 5987, lu par les
    # navigateurs et par la fenêtre « Enregistrer sous » de l'application).
    stem, dot, ext = name.rpartition(".")
    ascii_stem = "".join(ch for ch in unicodedata.normalize("NFKD", stem).encode("ascii", "ignore").decode() if ch.isalnum() or ch in "-_")
    ascii_name = f"{ascii_stem or 'decompte'}.{ext}" if dot else (ascii_stem or "decompte")
    quoted = urllib.parse.quote(name, safe="")
    return Response(
        content=data,
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": f'attachment; filename="{ascii_name}"; filename*=UTF-8\'\'{quoted}'},
    )


@app.get("/api/pages/{dossier_id}/{number}")
def page_image(dossier_id: str, number: int) -> FileResponse:
    # l'identifiant est celui donné à l'analyse, rien d'autre : « .. » sortirait du dossier
    if not ID_RE.match(dossier_id) or number < 0:
        raise HTTPException(404, "Page introuvable")
    path = DATA_DIR / dossier_id / "pages" / f"page-{number}.jpg"
    if not path.exists():
        raise HTTPException(404, "Page introuvable")
    return FileResponse(path, media_type="image/jpeg")
