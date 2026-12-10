# Projektregeln

## Versionierung nach Git-Commit

- Verwende den letzten lokalen Git-Commit (`HEAD`) als Bezug für einen neuen Projektstand.
- Vergleiche vor neuen inhaltlichen Änderungen die Version aus `git show HEAD:package.json` mit der Version der lokalen `package.json`.
- Sind beide Versionen gleich, erhöhe die Version für den neuen Stand einmal. Erhöhe bei normalen Änderungen die Patch-Version, beispielsweise von `1.0.9` auf `1.0.10`, sofern der Benutzer keine andere Version vorgibt.
- Ist die lokale Version bereits gegenüber `HEAD` erhöht, behalte sie für alle weiteren Änderungen bis zum nächsten Commit bei. Mehrere Aufträge, Korrekturen, Tests und Builds innerhalb dieses noch nicht committeten Standes verwenden dieselbe Version.
- Sobald dieser Stand committet wurde, löst die nächste inhaltliche Änderung wieder eine einmalige Erhöhung aus. Der Commit selbst und das bloße Wiederholen eines Builds erhöhen die Version nicht.
- Ein vorhandener uncommitteter Diff allein zeigt noch nicht, ob die Version bereits erhöht wurde. Entscheidend ist der Versionsvergleich mit `HEAD`.
- Halte die Versionsangaben an den in [version-definitions and install.txt](<version-definitions and install.txt>) aufgeführten Stellen konsistent. Erzeuge die Einrichtungsskripte mit `npm run build:setup` neu. Historische Versionshinweise, Abhängigkeitsversionen und Protokoll-/Registrierungsrevisionen behalten ihre jeweilige Bedeutung.
- Diese Regel gilt ab dem nächsten inhaltlichen Änderungsauftrag. Das Hinterlegen dieser Regel löst selbst keine Versionserhöhung aus.

## Arbeitsordner bereinigen

Der Ordner `work/` im Projektstamm dient als Ablage für temporäre Dateien.

- Prüfe den Arbeitsordner zu Beginn und zum Abschluss jeder Aufgabe.
- Entferne zum Abschluss die für diese Aufgabe erzeugten Zwischenstände, sobald sie entbehrlich sind. Dazu gehören regenerierbare Testprofile, Build-Ausgaben und Caches.
- Entferne bei der Prüfung eindeutig temporäre Überreste abgeschlossener Aufgaben, wenn ihre jüngste Änderung mindestens 14 Tage zurückliegt. Prüfe bei Ordnern auch das Änderungsdatum ihrer Inhalte.
- Bewahre Zwischenstände auf, die für die Fortsetzung eines Chats gebraucht werden. Ein abgeschlossener Antwortzug und das Alter dieser Dateien sind allein kein Grund zum Löschen.
- Bewahre außerdem benötigte Skripte, referenzierte Testbelege, auszuliefernde Ergebnisse und Nutzerdaten auf. Kläre die Zuordnung unklarer Dateien vor dem Löschen.
- Prüfe vor einer rekursiven Bereinigung, dass der aufgelöste Zielpfad im Arbeitsordner liegt. Behandle Verzeichnisverknüpfungen als einzelne Einträge.
