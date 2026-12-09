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

    static int Main(string[] args)
    {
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
            System.Windows.Forms.MessageBox.Show("Blonay PDF n'a pas pu être lancé depuis " + dossier + " :\n" + e.Message,
                "Blonay PDF", System.Windows.Forms.MessageBoxButtons.OK, System.Windows.Forms.MessageBoxIcon.Error);
            return 1;
        }
    }
}
