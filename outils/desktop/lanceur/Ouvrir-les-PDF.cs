/*
 * Ouvrir-les-PDF.exe : le petit fichier à choisir comme application par défaut
 * pour les PDF, quand Blonay PDF est posé sur un serveur.
 *
 * Pourquoi : choisir BlonayPDF.exe du partage fait relancer, à chaque
 * double-clic, tout le programme (plus de 150 Mo) depuis le réseau, seulement
 * pour qu'il passe aussitôt la main à sa copie sur le poste (voir
 * copie-locale.js). C'est cela qui rendait l'ouverture si longue.
 *
 * Ce lanceur pèse quelques kilo-octets : il lit la fiche de version du
 * partage, et si la copie de cette version est déjà prête sur le poste
 * (%LOCALAPPDATA%\BlonayPDF\programme\<version>), il l'ouvre directement avec
 * le document, en lui donnant le chemin du partage, exactement comme le fait
 * demarrage.js. Sinon (premier lancement, nouvelle version posée, poste
 * inconnu), il passe par BlonayPDF.exe du partage, qui recopie et ouvre.
 *
 * Il sert aussi de fenêtre d'attente : pendant que demarrage.js recopie une
 * nouvelle version sur le poste (rien de Chromium ne peut s'afficher à ce
 * moment-là), il est lancé avec « --preparation <dossier de la copie> » et
 * montre « Préparation de Blonay PDF… » jusqu'à ce que l'application soit là.
 * Et si une copie est déjà en cours sur le poste, un double-clic l'attend au
 * lieu d'en lancer une seconde.
 *
 * Aucun appel réseau autre que la lecture du dossier où il est posé, rien
 * d'écrit, ni registre ni fichier. Compilé par la CI Windows avec le csc du
 * .NET Framework 4 présent sur tous les postes (C# 5 : pas de syntaxe récente).
 */
using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("Blonay PDF")]
[assembly: AssemblyDescription("Blonay PDF")]
[assembly: AssemblyProduct("Blonay PDF")]
[assembly: AssemblyCompany("Atelier Neroli")]
[assembly: AssemblyVersion("2.0.0.0")]
[assembly: AssemblyFileVersion("2.0.0.0")]

static class OuvrirLesPdf
{
    const string PROGRAMME = "BlonayPDF.exe";
    const string COMPLETE = ".copie-complete";
    const string ENV_PARTAGE = "BLONAY_DOSSIER_PARTAGE";
    const string VERROU = ".verrou";
    const int ATTENTE_MAX_MS = 15 * 60 * 1000;

    // Le même nettoyage que cleDeVersion() dans copie-locale.js.
    static string Propre(string s)
    {
        string t = Regex.Replace(s ?? "", "[^0-9A-Za-z]+", "");
        return t.Length > 24 ? t.Substring(0, 24) : t;
    }

    static string Champ(string json, string nom)
    {
        Match m = Regex.Match(json, "\"" + nom + "\"\\s*:\\s*\"([^\"]*)\"");
        return m.Success ? m.Groups[1].Value : "";
    }

    /** Le nom du dossier de la copie, tel que demarrage.js le donne. */
    static string CleDeVersion(string dossier)
    {
        try
        {
            string json = File.ReadAllText(Path.Combine(dossier, "version.json"), Encoding.UTF8);
            string commit = Champ(json, "commit"), date = Champ(json, "date");
            if (commit.Length > 0 && date.Length > 0) return Propre(commit) + "-" + Propre(date);
        }
        catch (Exception) { }
        return null;
    }

    static bool SurLeReseau(string dossier)
    {
        if (dossier.StartsWith(@"\\")) return true;
        try { return new DriveInfo(Path.GetPathRoot(dossier)).DriveType == DriveType.Network; }
        catch (Exception) { return false; }
    }

    // Les règles de Windows pour passer un argument tel quel (guillemets et
    // barres obliques inverses qui les précèdent).
    static string Citer(string a)
    {
        StringBuilder b = new StringBuilder("\"");
        int barres = 0;
        foreach (char c in a)
        {
            if (c == '\\') { barres++; continue; }
            if (c == '"') { b.Append('\\', barres * 2 + 1); b.Append('"'); }
            else { b.Append('\\', barres); b.Append(c); }
            barres = 0;
        }
        b.Append('\\', barres * 2);
        return b.Append('"').ToString();
    }

    static void Lancer(string exe, string arguments, string partage)
    {
        ProcessStartInfo info = new ProcessStartInfo(exe, arguments);
        info.UseShellExecute = false;
        info.WorkingDirectory = Path.GetDirectoryName(exe);
        if (partage != null) info.EnvironmentVariables[ENV_PARTAGE] = partage;
        Process.Start(info);
    }

    static bool ApplicationOuverte()
    {
        foreach (Process p in Process.GetProcessesByName("BlonayPDF"))
        {
            try { if (p.MainWindowHandle != IntPtr.Zero) return true; } catch (Exception) { }
        }
        return false;
    }

    /**
     * La fenêtre d'attente. Elle se ferme quand une fenêtre de Blonay PDF est
     * là, ou peu après la fin de la copie, ou si la copie a été abandonnée
     * (demarrage.js montre alors sa propre erreur), et au plus tard après
     * quinze minutes.
     */
    static int Preparation(string copie)
    {
        Application.EnableVisualStyles();
        Form f = new Form();
        f.Text = "Blonay PDF";
        f.FormBorderStyle = FormBorderStyle.FixedDialog;
        f.MaximizeBox = false; f.MinimizeBox = false;
        f.StartPosition = FormStartPosition.CenterScreen;
        f.ClientSize = new System.Drawing.Size(440, 128);
        f.BackColor = System.Drawing.Color.White;
        f.TopMost = true;
        try { f.Icon = System.Drawing.Icon.ExtractAssociatedIcon(Assembly.GetExecutingAssembly().Location); } catch (Exception) { }
        Label titre = new Label();
        titre.Text = "Préparation de Blonay PDF sur ce poste…";
        titre.Font = new System.Drawing.Font("Segoe UI", 11f, System.Drawing.FontStyle.Bold);
        titre.SetBounds(20, 16, 400, 24);
        Label detail = new Label();
        detail.Text = "Une nouvelle version se recopie depuis le serveur, une seule fois.\nCela peut prendre jusqu'à une minute. Inutile de recliquer.";
        detail.Font = new System.Drawing.Font("Segoe UI", 9f);
        detail.SetBounds(20, 44, 400, 36);
        ProgressBar barre = new ProgressBar();
        barre.Style = ProgressBarStyle.Marquee;
        barre.MarqueeAnimationSpeed = 30;
        barre.SetBounds(20, 90, 400, 16);
        f.Controls.Add(titre); f.Controls.Add(detail); f.Controls.Add(barre);

        DateTime debut = DateTime.Now;
        DateTime? complete = null;
        int sansVerrou = 0;
        System.Windows.Forms.Timer minuterie = new System.Windows.Forms.Timer();
        minuterie.Interval = 500;
        minuterie.Tick += delegate
        {
            bool fini = File.Exists(Path.Combine(copie, COMPLETE));
            if (fini && complete == null) complete = DateTime.Now;
            bool enCours = Directory.Exists(copie + VERROU);
            sansVerrou = (!fini && !enCours) ? sansVerrou + 1 : 0;
            if (ApplicationOuverte()
                || (complete != null && (DateTime.Now - complete.Value).TotalSeconds > 10)
                || sansVerrou > 10
                || (DateTime.Now - debut).TotalMilliseconds > ATTENTE_MAX_MS)
            {
                minuterie.Stop();
                f.Close();
            }
        };
        f.Shown += delegate { minuterie.Start(); };
        Application.Run(f);
        return 0;
    }

    static int Main(string[] args)
    {
        if (args.Length == 2 && args[0] == "--preparation") return Preparation(args[1]);

        string dossier = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
        StringBuilder arguments = new StringBuilder();
        foreach (string a in args) arguments.Append(arguments.Length > 0 ? " " : "").Append(Citer(a));

        try
        {
            string cle = SurLeReseau(dossier) ? CleDeVersion(dossier) : null;
            if (cle != null)
            {
                string local = Environment.GetEnvironmentVariable("LOCALAPPDATA");
                if (string.IsNullOrEmpty(local)) local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
                string copie = Path.Combine(Path.Combine(Path.Combine(local, "BlonayPDF"), "programme"), cle);
                string exe = Path.Combine(copie, PROGRAMME);
                // Une copie de cette version déjà en cours sur le poste (un
                // double-clic précédent) : on l'attend plutôt que de relancer
                // le gros programme, qui en ferait une seconde.
                DateTime fin = DateTime.Now.AddMilliseconds(ATTENTE_MAX_MS);
                while (!File.Exists(Path.Combine(copie, COMPLETE)) && Directory.Exists(copie + VERROU) && DateTime.Now < fin)
                    Thread.Sleep(500);
                if (File.Exists(Path.Combine(copie, COMPLETE)) && File.Exists(exe))
                {
                    Lancer(exe, arguments.ToString(), dossier);
                    return 0;
                }
            }
        }
        catch (Exception) { /* on passe par le programme du partage */ }

        try { Lancer(Path.Combine(dossier, PROGRAMME), arguments.ToString(), null); return 0; }
        catch (Exception e)
        {
            MessageBox.Show("Blonay PDF n'a pas pu être lancé depuis " + dossier + " :\n" + e.Message,
                "Blonay PDF", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }
}
