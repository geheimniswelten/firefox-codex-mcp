# AMO-Signierung aus dem Projekt

Die Signierung bleibt vom GitHub-Release getrennt. `SIGN.cmd` und `SIGN.ps1`
reichen die gebauten ZIPs bei Mozilla im Kanal **unlisted** ein und speichern die
signierte Datei als `dist/firefox-codex-mcp-extension-<Version>.xpi`. Der Name passt
zum vorhandenen `RELEASE.cmd`. Es werden keine Tags angelegt und keine Dateien
auf GitHub veroeffentlicht. Automatische Firefox-Updates werden hiermit noch
nicht eingerichtet.

## Einmalige Einrichtung unter Windows

1. Fuer den AMO-Account, dem dieses Add-on gehoert, unter
   <https://addons.mozilla.org/de/developers/addon/api/key/> Zugangsdaten erstellen.
2. Im Projektverzeichnis `SIGN.cmd -SetupCredentials` ausfuehren.
3. JWT issuer / API key und JWT secret / API secret eingeben. Das Secret wird
   verdeckt abgefragt.

Die Zugangsdaten liegen unter
`%LOCALAPPDATA%\FirefoxCodexMcp\amo-credentials.xml`, **ausserhalb des Repositorys**.
Windows PowerShell verschluesselt das Secret mit DPAPI fuer diesen
Windows-Benutzer auf diesem Rechner. Die Datei gehoert nicht in Git oder in ein
Release. Zum Entfernen der gespeicherten Zugangsdaten diese Datei loeschen.
Das Skript schreibt Schluessel und Secret nicht in die Konsolenausgabe und gibt
sie nicht als Kommandozeilenparameter an Node weiter.

Alternativ koennen `WEB_EXT_API_KEY` und `WEB_EXT_API_SECRET` bereits in der
Prozessumgebung gesetzt sein. Beide zusammen haben Vorrang vor der Datei.
Teilweise gesetzte Umgebungsvariablen werden als Fehler behandelt.

## Normaler Ablauf

`build.cmd` ohne Parameter aufrufen. Nach einem erfolgreichen Build erscheint
**nur bei lokal vorhandenen Zugangsdaten** die Frage:

```text
Diese Version bei AMO signieren lassen? [j/N]
```

Mit `j` startet die Signierung; Eingabe oder `n` beendet nur den lokalen Build.
Andere Nutzer, die das Repository selbst bauen, bekommen ohne ihre eigene
Einrichtung keine Signierungsfrage und loesen keinen AMO-Upload aus.
Das Skript besitzt keine mitgelieferten Zugangsdaten. Auch mit fremden
Zugangsdaten erlaubt AMO das Einreichen nur Autoren dieses Add-ons.

Die letzte Git-Commit-Version bleibt der Bezug fuer die Versionsregel des
Projekts. Signieren und erneutes Bauen erhoehen die Versionsnummer nicht.
Eine bei AMO bereits verwendete Versionsnummer kann nicht fuer einen anderen
Paketinhalt wiederverwendet werden.

## Einzeln starten und fortsetzen

```bat
SIGN.cmd
SIGN.cmd -NoWait
SIGN.cmd -DownloadOnly -NoWait
```

- Ohne Zusatz wartet das Skript bis zu 30 Minuten auf Mozillas Freigabe.
  `-WaitMinutes 60` und `-PollSeconds 30` aendern Wartezeit und Abfrageintervall.
- `-NoWait` wartet nach dem Einreichen nicht auf die Signierung. Die vorgelagerte
  Validierung kann trotzdem bis zu fuenf Minuten dauern, da erst danach eine
  Version mit ihrem Quellpaket eingereicht werden kann.
- `-DownloadOnly` fragt eine vorhandene Version ab und laedt sie nach Freigabe
  herunter. Es erzeugt keine neue Version. Ohne `-NoWait` wartet auch dieser
  Aufruf auf die Freigabe.
- Bei bereits manuell eingereichten Versionen wird kein neuer Upload erzeugt.
- Nach einem Abbruch oder einer noch laufenden Pruefung `SIGN.cmd` erneut starten.
  Upload-ID und Paketpruefsummen werden ohne Zugangsdaten unter `.local/amo/`
  gespeichert. Dieser Ordner wird nicht mitgepackt. Vorhandene AMO-Versionen
  werden unabhaengig von diesem Zwischenstand ueber die API erkannt.
- Voruebergehende Netzwerkfehler bei Statusabfragen und Downloads sowie
  HTTP 408/429/500/502/503/504 werden bis zu dreimal wiederholt (nach 1, 3 und
  8 Sekunden). Jede Anfrage erhaelt einen frischen JWT. Erkennbare Ursachen wie
  `ECONNRESET` oder `ETIMEDOUT` werden ohne Zugangsdaten ausgegeben. Uploads und
  andere schreibende API-Aufrufe werden nach einer unklaren Antwort nicht blind
  wiederholt; der naechste Skriptaufruf fragt zuerst den bestehenden Stand ab.
- Solange ein Upload laeuft, zum Fortsetzen **nur `SIGN.cmd`** starten. Die beiden
  ZIP-Dateien nicht neu bauen oder ersetzen: Der gespeicherte Zwischenstand ist
  an genau diese Paketpruefsummen gebunden. Eine Korrektur des lokalen
  Signierungsskripts kann mit den unveraenderten Paketen verwendet werden.
- Exitcode `0`: signierte XPI gespeichert. `2`: noch in Bearbeitung; erneut
  starten. `1`: Fehler. `SIGN_NO_PAUSE=1` unterdrueckt das wartende Ergebnisfenster
  von `SIGN.cmd`. `SIGN.ps1` hat grundsaetzlich keine Abschlusspause.

Fuer gezielte automatisierte Aufrufe kann `build.ps1 -Sign` die Signierung direkt
starten; `-SignNoWait` reicht ein und wartet anschliessend nicht auf die Freigabe.
Der normale Aufruf von `build.ps1` ohne diese Parameter bleibt lokal. Bei
laufender AMO-Pruefung bleibt der lokale Build erfolgreich; spaeter `SIGN.cmd`
zum Abholen der XPI starten. Ein Signierungsfehler wird als Fehler gemeldet.

Die Umsetzung nutzt die AMO-API v5 direkt mit den Bordmitteln von Node.js 22.
Es werden keine zusaetzlichen npm-Pakete benoetigt. Das Quellpaket wird zusammen
mit der neuen Version eingereicht; die Kompatibilitaet wird auf Desktop-Firefox
begrenzt. Ein bestehendes Add-on mit der ID aus dem Manifest muss bei AMO bereits
vorhanden sein; neue Add-on-Eintraege werden nicht automatisch angelegt.

Vor dem Upload werden Version, Add-on-ID und die Uebereinstimmung zwischen
Erweiterung, aktuellem Erweiterungsverzeichnis und Quellpaket geprueft. Bei einem
bereits begonnenen Upload werden geaenderte Pakete abgewiesen. Fuer Downloads
muss AMO den Status `public` melden (auch im Kanal `unlisted` bedeutet dies
freigegeben). Anschliessend werden die AMO-Pruefsumme, die ID und Version im XPI
sowie das Vorhandensein von `META-INF/mozilla.rsa` geprueft. Bei eigenen Uploads
wird zusaetzlich der Paketinhalt verglichen. Da Mozilla `manifest.json` beim
Signieren neu formatiert, wird nur fuer diese Datei der geparste JSON-Inhalt
verglichen. Andere Dateien muessen bytegenau uebereinstimmen. Geaenderte Werte,
Array-Reihenfolgen oder Berechtigungen im Manifest werden weiter abgewiesen.
Dies ist keine eigene kryptografische
Validierung der Mozilla-Signatur; diese uebernimmt Firefox bei der Installation.
Ein unsigniertes ZIP wird nicht als fertige XPI gespeichert. Die fertige Datei
wird erst nach erfolgreicher Pruefung atomar ersetzt.

Mozillas manuelle Pruefungen koennen laenger dauern und werden nicht umgangen.
Der lokale Native-Messaging-Helfer wird durch Signierung oder Add-on-Installation
nicht automatisch aktualisiert.

Referenzen:
- [AMO API: Versionen, Quellen und Uploads](https://mozilla.github.io/addons-server/topics/api/addons.html)
- [AMO API: JWT-Authentifizierung](https://mozilla.github.io/addons-server/topics/api/auth.html)
- [Mozilla: web-ext sign](https://extensionworkshop.com/documentation/develop/web-ext-command-reference/#web-ext-sign)
