# Prima Vista – Roadmap und Architektur

Ziel: Blattspiel am Klavier trainieren. Theorie ist nie Selbstzweck, sondern immer an das Spielen
gebunden: **sehen → verstehen → spielen**.

Grundprinzip: Alles ergibt harmonisch Sinn. Jede Übung außer „Einzelnoten“ findet in einer Tonart
statt (gewählt oder zufällig gezogen), mit korrekter Vorzeichnung und enharmonisch korrekter
Schreibweise (Cis-Dur hat Eis und His, nicht F und C).

Für alle Modi gelten: das gemeinsame Aufgabenmodell, die Mehrton-Prüfung, das Design,
Klaviersystem/Violin-/Bassschlüssel, Tonumfang-Presets und Lagen-Gewichtung.

## Status

| Teil | Thema                              | Status        |
| ---- | ---------------------------------- | ------------- |
| –    | Einzelnoten, Klaviersystem, Design | fertig        |
| –    | Wissensebene (Tipps, Erklärungen, Lektionen) | fertig |
| 1    | Musiktheorie-Kern                  | fertig        |
| 2    | Intervalle                         | fertig        |
| 3    | Akkorde                            | fertig        |
| 4    | Tonart erkennen                    | fertig        |
| 5    | Rhythmus (Timing-, Audio-Engine)   | fertig        |
| 5a   | Akkordsymbole (Tonklassen, adaptiv) | fertig       |
| 5b   | Freies Spiel (Live-Analyse)        | fertig        |
| 5c   | Aufnahme und Export zur Analyse    | fertig        |
| 6    | Adaptive Logik                     | begonnen (Baustein in 5a) |
| 7    | Abfolgen (Progressionen, Phrasen)  | geplant       |
| 8    | Vorauslesen, beide Hände           | geplant       |
| 9    | Leadsheets, Voicings               | geplant       |
| 10   | Tonleitern                         | geplant       |
| 11   | Gehörbildung                       | geplant       |
| 12   | Gemischter Modus                   | geplant       |
| 13   | Prima-Vista-Modus                  | Fernziel      |

## Abhängigkeiten

```
            ┌──────────────── 1 Theorie-Kern ────────────────┐
            │            │             │            │         │
        2 Intervalle  3 Akkorde   4 Tonart     10 Tonleitern  │
            │            │                          │         │
            │            └──── 7 Abfolgen ──────────┤         │
            │                    │   │              │         │
 5 Rhythmus (Timing + Audio) ────┘   │              │         │
            │                        │              │         │
            ├──── 8 Vorauslesen/beide Hände ────────┤         │
            │                        │              │         │
            │                  9 Leadsheets/Voicings│         │
            │                                       │         │
 11 Gehörbildung (Audio aus 5, Inhalte aus 2/3/7) ──┘         │
 6 Adaptive Logik (Statistik; wirkt auf alle Modi) ───────────┘
 12 Gemischter Modus (alle fertigen Modi, 6 empfohlen)
 13 Prima-Vista (5, 7, 8, Passagen-Generator; MusicXML-Import)
```

- **1** ist Grundlage für alles mit Tonart.
- **5** liefert Timing- und Audio-Engine; **7, 8, 11, 13** setzen sie (optional bzw. zwingend) voraus.
- **6** braucht nur die einheitliche Statistik und kann jederzeit nach 4 kommen; sinnvoll vor 12.
- **7** liefert den Passagen-Generator (Phrasen), den **8, 9, 11, 13** erweitern.

## Architektur

```
src/
  core/        Tonhöhe (gespelte Pitch inkl. Doppelvorzeichen), Schlüssel, Notensatz-Regeln
               (Staff-Zuordnung, Hilfslinien, 8va/8vb), Tonumfang, Presets, Lagen-Gewichtung,
               Storage, Migrationen
  theory/      Musiktheorie-Kern: Intervalle, Tonarten, Tonleiter-Katalog, Akkorde, Benennungen
  exercises/   Aufgabenmodell (Task/Step), Matcher, Auswahl (WeightedSelector), Übungsgeneratoren
  trainer/     Übungsschleife: Aufgabe → Eingabe prüfen → Statistik → nächste Aufgabe
  input/       InputHub + Quellen (Web MIDI, Computertastatur); Bildschirmtastatur in ui/
  render/      VexFlow-Renderer (Vorzeichnung, Vorzeichen-Logik, Klaviersystem)
  stats/       Einheitliche Statistik pro Übungselement
  knowledge/   Wissensebene: Tipps, Erklärungen, Lektionen (ein Provider pro Modus), Markdown
  content/     Alle Texte der Wissensebene als Markdown – getrennt vom Code
  modes.ts     Modus-Register (Name, Status, Übung, Einstellungen, Statistik-Ansicht)
  ui/          App-Shell, Modus-Navigation, Tastatur, Antwort-Panels, Statistik-Tabelle
  rhythm/      Rhythmus: Notenwerte, Muster-Katalog, Generator, Zählsilben, Auswertung
  timing/      Timing-Engine: Transport, Metronom, Latenz-Kalibrierung
  audio/       Audio-Engine per Web Audio (synthetisch: Klick, einfacher Klavierklang)
  explore/     Live-Analyse des freien Spiels (Akkord, Hände, Tonart, Funktion)
  recording/   Aufnahme: Recorder, IndexedDB-Speicher, Auswertung, Kennzahlen, Export
               (MIDI, JSON, Markdown, ZIP), Wiedergabe
  passages/    (Teil 7+) Generator für Notenpassagen
```

### Designentscheidungen (übergreifend)

**Gespelte Tonhöhen statt MIDI.** Jede Note ist `Stufe + Alteration (−2…+2) + Oktave`. Notation,
Namen und Theorie arbeiten nur damit; MIDI-Nummern dienen ausschließlich dem Vergleich mit dem
Gespielten (enharmonisch gleich = richtig gespielt).

**Theorie aus Intervallarithmetik.** Transponieren heißt „Buchstaben um n Stufen weiter, dann
Alteration so wählen, dass die Halbtonzahl stimmt“. Daraus folgen Tonleitern, Akkorde und
Vorzeichnung automatisch enharmonisch korrekt; es gibt keine Nachschlagetabellen pro Tonart.

**Tonarten.** Eine Tonart ist `Grundton (gespelt) + Dur/Moll`, ihre Vorzeichnung eine Zahl im
Quintenzirkel (−7…+7). 15 Dur- und 15 Moll-Tonarten inklusive der enharmonischen Paare.
Moll-Konvention: Basis natürliches Moll; V und vii° (bzw. V7, vii°7) aus harmonischem Moll, weil
Dominante und Leitton harmonisch die Regel sind. „Leitereigen“ in Moll = natürliches Moll plus
erhöhte 7. Stufe.

**Aufgabenmodell.** Eine `Task` hat ein Notensystem (Violin/Bass/Klaviersystem), optional eine
Tonart (→ Vorzeichnung), eine Folge von `Steps` (jeder Step = gleichzeitig zu spielende Töne)
und eine Antwortart: `play` (Klavier) oder `choice` (Auswahl per Klick/Tastatur, z. B. Tonart
erkennen) oder `perform` (im Tempo ausgeführt, z. B. Rhythmus – ausgewertet von der jeweiligen
Oberfläche mit der Timing-Engine, Ergebnis pro Übungselement an den Trainer). Abfolgen und Prima
Vista bauen darauf auf: Steps mit Einsatzzeit (Schläge) auf einem `Transport`.

**Mehrton-Prüfung.** Ein Step ist gelöst, wenn alle Töne gleichzeitig gehalten werden. Ein falscher
Ton ist sofort ein Fehler. Optional ein Zeitfenster: alle Töne müssen innerhalb von n ms nach dem
ersten angeschlagen sein. Das Ergebnis nennt fehlende und überzählige Töne.

**Auswahl und Gewichtung.** Jede Übung erzeugt Kandidaten `(Übungselement, konkrete Realisierung,
Grundgewicht)`. Das Grundgewicht ist die Lagen-Gewichtung der Realisierung. Der
`WeightedSelector` zieht proportional zu `Grundgewicht × Modifikatoren`; die adaptive Logik
(Teil 6) ist ein Modifikator pro Übungselement. So gilt beides einheitlich für alle Modi.

**Einheitliche Statistik.** Schlüssel pro Übungselement, z. B. `note|treble|C4`,
`interval|M3|up|mel`, `chord|E♭-major|ii|7|1`, `keysig|-3`. Gespeichert: Treffer, Fehler,
Reaktionszeiten, letzte 50 Versuche, Verwechslungen, zuletzt geübt. Jeder Modus liefert seine
eigene Gruppierung für die Statistik-Tabelle.

**Einstellungen.** Ein Objekt mit gemeinsamen Teilen (Notensystem, Tonumfang, Gewichtung, Tonart,
Anzeige, Eingabe) und je einem Abschnitt pro Modus; jeder Abschnitt wird beim Laden validiert, alte
Formate werden migriert.

**Eingabe ohne MIDI.** Computertastatur: gleichzeitig gedrückte Tasten = Akkord. Bildschirmtastatur:
Auswahlmodus für mehrstimmige Aufgaben (Tasten an-/abwählen, mit Button oder Leertaste
bestätigen; die Klick-Reihenfolge gilt bei melodischen Aufgaben). Modi ohne Klaviereingabe werden
mit Buttons beantwortet, die per Tab/Enter auch über die Tastatur bedienbar sind.

**Modus-Auswahl.** Ein Register beschreibt alle Modi mit Status; fertige sind wählbar, geplante
erscheinen dezent ausgegraut.

**Wissensebene (fester Bestandteil jedes Modus).** Musiktheorie wird vermittelt, ohne den
Übungsfluss zu stören – alles ist ausgeblendet, bis man es anfordert:
- **Tipp** (N): Hinweis während der Aufgabe, der die Lösung nicht verrät.
  Der Versuch zählt als „mit Hilfe“: eigene Zähler (`assistedHits/assistedMisses`), Markierung
  `help` in den letzten Versuchen, eigene Spalte in der Statistik; Quote und Ø-Zeit zählen nur
  Antworten ohne Hilfe.
- **Mehr erfahren** (M): Erklärung zu genau dieser Aufgabe nach der Antwort. Während sie offen ist,
  hält der Trainer an (weiter mit Enter, Button oder beliebiger Klaviertaste). Wird sie erst
  während der nächsten Aufgabe geöffnet, verfällt deren Reaktionszeit. Optional automatisch.
- **Lektion** (B): Einführung pro Modus – was man lernt, warum es fürs
  Blattspiel zählt, eine praktische Methode, Notenbeispiele (VexFlow) und ein Übungstipp.
- **Inhalte** liegen als Markdown unter `src/content/`: `lessons/<modus>.md` und
  `knowledge/<modus>.md` mit `## id`-Abschnitten und `{platzhaltern}`, die ein Provider in
  `src/knowledge/` aus `Task.info` (den Theorie-Daten jeder Aufgabe) füllt. Notenbeispiele als
  ```` ```noten ````-Block. Tests prüfen, dass jeder Abschnitt existiert, jeder Platzhalter gefüllt
  wird, Tipps die Lösung nicht nennen und alle Notenbeispiele gültig sind.
- **Überspringen** (→): zeigt die Lösung (mit „Mehr erfahren“) und geht weiter. Zählt weder als
  Treffer noch als Fehler, sondern als eigene Kategorie (`skipped`, Markierung in den letzten
  Versuchen, eigene Spalte in der Statistik) – die adaptive Logik kann es gesondert werten.
- **Tastenkürzel** liegen nie auf Klaviertasten der Computertastatur (A–Ä, W–P, Y/X): Wissen auf
  B N M (rechte untere Reihe), Ablauf auf → / Enter / Esc, Leertaste für Bestätigen bzw. Tippen,
  Übersicht mit ?. Ein Test prüft die Konfliktfreiheit; neue Kürzel kommen ins zentrale Register
  `ui/shortcuts.ts`.
- **Pflicht für jeden neuen Teil:** Tipps, Erklärungen nach der Antwort und eine Lektion als
  Inhaltsdateien plus Provider; ohne sie gilt ein Teil nicht als fertig.

---

## Teil 1: Musiktheorie-Kern ✔

- Intervalle (Nummer + Qualität), Berechnung zwischen zwei Tönen, Transposition, deutsche Namen.
- Tonarten: alle 15 Dur und 15 Moll, Vorzeichnung, parallele Tonart, deutsche Namen
  (Cis-Dur, cis-Moll, Es-Dur, es-Moll, Ces-Dur …).
- Tonleiter-Katalog (erweiterbar, mit Beschreibung): Dur; natürliches, harmonisches, melodisches
  Moll; Dur- und Moll-Pentatonik; Blues; Ionisch bis Lokrisch; Bebop-Dominante; Alteriert.
  Jede Tonleiter ist als gespelte Intervallfolge definiert (jede Stufe ein eigener Buchstabe,
  Pentatonik/Blues ausgenommen).
- Akkorde: Dreiklänge und Septakkorde als Stufenakkorde, Umkehrungen, Akkordsymbole im Jazz-Stil
  (Cmaj7, Dm7, G7, Bm7♭5, B°7), Stufen (I, ii, V7, viiø7) und Funktionen (T, Sp, Dp, S, D, Tp, Dv
  bzw. t, s, D, tP, sP in Moll).
- Unit-Tests für alle Tonarten (sieben verschiedene Buchstaben, Übereinstimmung mit der
  Vorzeichnung, Eis/His in Cis-Dur, Fes/Ces in Ces-Dur, Doppelkreuze in dis- und ais-Moll).

## Teil 2: Intervalle ✔

Abhängig von: 1.
- Melodisch (nacheinander), harmonisch (übereinander) oder gemischt.
- In einer Tonart (nur leitereigene Töne) oder chromatisch (ohne Vorzeichnung, keine
  Doppelvorzeichen).
- Auswahl der Intervalle (kleine Sekunde bis Oktave, Tritonus als übermäßige Quarte bzw.
  verminderte Quinte) und der Richtung.
- Nach der Antwort der Intervallname („große Terz aufwärts“).
- Übungselement: Intervall × Richtung × Darstellung; die konkrete Lage wird über die
  Lagen-Gewichtung gezogen.

## Teil 3: Akkorde ✔

Abhängig von: 1, Mehrton-Prüfung.
- Stufenakkorde der Tonart, Dreiklänge und/oder Septakkorde, Grundstellung und Umkehrungen einzeln
  wählbar; enge Lage.
- Genau die notierten Töne in der notierten Lage; Zeitfenster für das Anschlagen einstellbar;
  zusätzliche Töne sind Fehler; Reaktionszeit bis zum vollständigen Akkord.
- Nach der Antwort: Symbol, Stufe, Funktion, Lage („Am, vi, Tp, 1. Umkehrung“); bei Fehlern
  fehlende und überzählige Töne, richtige Tasten markiert.
- Im Klaviersystem bleibt ein Akkord, der über C4 reicht, in einem System (dem mit weniger
  Hilfslinien), solange er dort ohne Oktavierung passt – eine Hand liest ihn zusammen.

## Teil 4: Tonart erkennen ✔

Abhängig von: 1.
- Vorzeichnung im Notensystem; Antwort: Dur- und parallele Moll-Tonart per Button.
- Quintenzirkel als ausblendbare Hilfe, hebt nach der Antwort die richtige Tonart hervor.
- Statistik pro Vorzeichnung.
- Die Antwort-Buttons sind nach Buchstaben sortiert (C, Cis, Ces, D …), nicht im Quintenzirkel,
  damit die Antwort nicht durch Abzählen entsteht; die Antwort zählt nur, wenn Dur und Moll stimmen.

## Teil 5: Rhythmus ✔

Abhängig von: Aufgabenmodell; liefert **Timing-Engine** und **Audio-Engine**.
- 1–4 Takte im 4/4-Takt, gespielt zum Metronom auf einer beliebigen Klaviertaste (MIDI oder
  Computertastatur), mit der Leertaste oder auf einer großen Tippfläche (Klick/Touch).
- Stufen: Viertel/Halbe → Achtel/Pausen → Punktierungen/Synkopen → Triolen/Sechzehntel; die
  Muster der gewählten Stufe kommen doppelt so oft.
- Tempo, Takte, Einzählen (0–2 Takte), Toleranz (± ms) einstellbar; Metronom hörbar
  (abschaltbar, Lautstärke) und immer optisch als pulsierender Messingpunkt mit Zählzeit.
- Auswertung pro Note: auf den Punkt / zu früh / zu spät / ausgelassen, Abweichung in ms unter der
  Note, zusätzliche Taps; Durchschnitt als Tendenz („du eilst / schleppst“).
- Kalibrierung: 12-mal zum Klick tippen, der Median-Versatz wird von allen Taps abgezogen.

Designentscheidungen (gegenüber der ersten Planung angepasst):
- **Uhr:** Master ist `performance.now()` – dieselbe Zeitbasis wie MIDI-, Tastatur- und
  Zeigerereignisse. Der Metronom-Klick wird über `getOutputTimestamp()` auf die Audio-Uhr
  umgerechnet und sample-genau geplant; ohne Ton läuft alles ohne AudioContext.
- **Timing-Engine** (`timing/`): `Transport` (Tempo, Startzeit, Schlag ↔ Zeit), `Metronome`
  (Look-ahead-Planung 120 ms, Tick 25 ms, Callbacks pro Schlag für die Optik),
  `estimateLatency` (Kalibrierung). Wiederverwendbar für Abfolgen, Vorauslesen und Prima Vista.
- **Audio-Engine** (`audio/`): Web Audio, synthetischer Klick (Akzent auf der 1), keine Dateien.
- **Rhythmus-Modul** (`rhythm/`): Muster-Katalog (`cells`), Generator, Zählsilben
  („1 und 2 und“, „1 e und e“, „1 tri ole“, stille Schläge in Klammern), Auswertung. Der
  Rhythmus läuft nicht über den Tonhöhen-Matcher: Aufgaben haben die Antwortart `perform`, die
  Rhythmus-Oberfläche wertet aus und meldet dem Trainer ein Ergebnis pro Muster.
- **Notation:** eigener `RhythmRenderer` – eine Linie mit Schlagzeugschlüssel, 4/4, Balken pro
  Schlag, Triolen, Punktierungen, Pausen; nach der Antwort farbig mit Abweichung pro Note.
  Lektionen nutzen ihn über ```` ```noten ```` mit `rhythmus: q 8 8 qd 8 | …`.
- **Statistik:** Übungselement = Muster (`rhythm|dotted-quarter-eighth`); „Ø Abweichung“ statt
  Reaktionszeit; Überspringen zählt für alle Muster der Aufgabe.
- Wissen: Lektion zu Notenwerten, Pausen, Punktierungen, Synkopen, Triolen und zum Zählen
  („1 und 2 und“, Silbenhilfen); Tipp = Zählweise des Rhythmus; Erklärung = Zählweise, eigene
  Ausführung mit Tendenz und eine kurze Beschreibung jedes Musters.

## Teil 5a: Akkordsymbole ✔

Abhängig von: 1, Mehrton-Prüfung; liefert den **Tonklassen-Matcher** (für Teil 9) und den ersten
Baustein der **adaptiven Logik** (Teil 6).
- Ein Akkordsymbol („Fmaj9“, „B♭m7“, „C/E“) wird gezeigt, gegriffen wird auf dem Klavier.
- Erkennung nach Tonklassen (`PitchClassMatcher`): jede Umkehrung, Lage und Verdopplung zählt;
  Option „Strikt“: der Grundton muss unten liegen; Slash-Akkorde verlangen immer den Basston.
  Bei 9/11-Akkorden (und 6/9) darf die Quinte fehlen.
- Fünf freischaltbare Levels (Dur/Moll/sus → add9/6 → Septakkorde → 9er und 6/9 → m11, 7sus4,
  Slash). Level n+1 öffnet sich bei ≥ 80 % über ≥ 20 Antworten ohne Tipp in Level n; „Alle Level
  freischalten“ überspringt die Regel.
- Schreibweise international (B, B♭; Standard, wie Songsheets und Logic) oder deutsch (H, B,
  Fis, Es); Grundtöne: weiße Tasten, alle 12 (Leadsheet-Schreibweise) oder Quintenzirkel-Reihenfolge
  (C G D A E H Fis Des As Es B F).
- Nach der Antwort: Töne, Intervallformel (1 – ♭3 – 5 – 7 – 9) und eine kleine Klaviatur mit
  gegriffenen, fehlenden und falschen Tönen.
- Statistik pro Akkordtyp (Quote, Ø Reaktionszeit, aktueller adaptiver Faktor).
- **Weiterprobieren bis richtig** (Standard in diesem Modus): Ein falscher Ton wird nur kurz
  markiert, die Aufgabe bleibt, bis der Akkord stimmt; kein Zeitfenster. Wer nicht weiterkommt,
  überspringt (→). Richtig nach Fehlgriffen zählt als eigene Kategorie „korrigiert“ (weder Fehler
  noch glatter Treffer; senkt die Quote, zählt nicht fürs Freischalten, adaptiv als halber Fehler).
  Für die anderen Klavier-Modi gibt es dieselbe Option (Standard aus).
- Pause nach einer richtigen Antwort einstellbar (Standard 1,5 s, alle Klavier-Modi).
- Adaptive Gewichtung pro Akkordtyp (aus / leicht / normal / stark) über `exercises/adaptive.ts`.
- Wissen: Lektion zum Lesen von Symbolen, Bausteinen, Umkehrungen, Slash-Akkorden und deutscher
  vs. internationaler Schreibweise; Tipp erklärt die Bausteine des Symbols (ohne Töne);
  Erklärung mit Tönen, Formel und Klangbeschreibung je Typ.

## Teil 5b: Freies Spiel ✔

Keine Aufgabe, keine Wertung: Die App zeigt live, was gerade klingt.

- **Akkorderkennung** (`theory/chordIdentify.ts`): Tonklassen der klingenden Töne gegen alle
  Akkordtypen aus 5a plus vermindert, übermäßig, halbvermindert, °7, 7♭9, 7♯9, 13, maj7♯11;
  Grundton im Bass bevorzugt, sonst Slash-Akkord; weitere Deutungen („auch deutbar als …“).
- **Analyse** (`explore/analysis.ts`, reine Funktionen): Töne richtig geschrieben (vom
  Akkordgrundton aus), Formel, Lage (Basston, eng/weit, ohne Quinte, Verdopplungen),
  Spannweite mit Greifbarkeit, passende Tonleitern, Intervall bei zwei Tönen.
- **Hände:** sicher per MIDI-Kanal (Split-Zonen am Keyboard), sonst geschätzt an der größten
  Lücke, wenn der Griff für eine Hand zu weit ist; je Hand eine eigene Deutung.
- **Tonart:** fest oder automatisch geschätzt (Krumhansl-Schmuckler über die zuletzt gespielten
  Töne, mit Sicherheit); dazu Stufe und Funktion inkl. Zwischendominanten und sus-Akkorden.
- **Verlauf** der gehaltenen Akkorde mit Stufen; **Sustain-Pedal** (CC 64) hält Töne.
- Wissensebene: Lektion „Freies Spiel“ (keine Tipps, da keine Aufgabe).

Ideen für später: Akkordfolge als Notenblatt/Leadsheet exportieren, Kadenzen erkennen
(ii–V–I, Quintfall), Melodie-Analyse der rechten Hand (Akkordton/Durchgang/Vorhalt),
Anschlagstärke und Timing-Gleichmaß, Voicing-Vorschläge („so klingt Cmaj9 offener“),
Akkordskala/Avoid-Notes für Improvisation. (Aufnahme und Wiedergabe: siehe Teil 5c.)

## Teil 5c: Aufnahme und Export zur Analyse ✔

Freies Spiel (Lieder, Begleitung zum Gesang, Improvisation) aufnehmen und so exportieren, dass ein
KI-Modell ohne weiteren Kontext Muster, Gewohnheiten, Stärken und Verbesserungen erkennen kann.

- **Aufnahme** (`recording/recorder.ts`, reine Logik ohne Timer): alle MIDI-Ereignisse mit dem
  Original-Zeitstempel (performance.now, auf 0,01 ms) – Note an/aus mit Anschlagstärke und Kanal,
  alle Controller (CC 64 Sustain u. a.), Pitchbend, Programmwechsel; auch Computer- und
  Bildschirmtastatur (Quelle wird mitgespeichert). Optional Start mit der ersten Note (vorher
  gedrücktes Pedal gilt ab 0) und Auto-Stopp nach einstellbarer Stille (Ende = 1 s nach der letzten
  Aktivität). Gehaltene Töne und Pedal werden am Ende gelöst. Marker per „,“ oder Button, mit Notiz
  (vorab oder nachträglich). R startet/stoppt (R ist keine Klaviertaste: zwischen E und F liegt keine
  schwarze Taste). Die Live-Erkennung läuft während der Aufnahme normal weiter; die Aufnahme läuft
  auch beim Moduswechsel weiter (Anzeige im Kopf).
- **Metronom** im Aufnahmebereich (Tempo, Schläge pro Takt, Klick hörbar oder nur Puls): Abschnitte
  mit Tempo und Zeit der ersten Zählzeit werden gespeichert → Schlag-/Taktposition jedes Ereignisses,
  Timing-Abweichung vom Achtelraster, Takte in Logic.
- **Speicher** (`recording/store.ts`): IndexedDB (`summaries`, `recordings`, `drafts`, `chunks`).
  Während der Aufnahme jede Sekunde ein Checkpoint (neue Ereignisse als Chunk + Entwurf mit
  Kontext/Markern/Metronom), beim Verlassen der Seite zusätzlich. Nach einem Neuladen wird die
  unterbrochene Aufnahme automatisch wiederhergestellt (höchstens die letzte Sekunde fehlt).
- **Verwaltung:** Liste mit Datum, Dauer, Notenzahl, Art; Detailansicht mit Kontextfeldern (Titel =
  Umbenennen, Art, Stück/Song, Tonart, „was ich dabei gemacht habe“, Fragen an die Analyse) – vor,
  während und nach der Aufnahme; Löschen mit Bestätigung.
- **Wiedergabe** (`recording/player.ts`, Look-ahead-Scheduler): per MIDI-Ausgang zurück ans Keyboard
  (mit Zeitstempeln an `send`, Pedal als CC 64; Programmwechsel werden nicht gesendet; beim Stopp
  Note-offs, Pedal auf, „All Notes Off“) oder mit einem einfachen synthetischen Klavierklang (Pedal
  verlängert die Töne). Position per Schieberegler; die Live-Erkennung zeigt bei der Wiedergabe mit.
- **Auswertung** (`recording/timeline.ts`, `metrics.ts`) mit denselben Funktionen wie die
  Live-Erkennung: Noten gepaart und mit Pedal verlängert; Hände per MIDI-Kanal (Split) oder
  geschätzt (Lücke im weiten Griff, sonst letzter Trennpunkt); Akkorde aus klingenden Tönen – wenn
  sie keinen Akkord ergeben, ohne die oberste Note (Melodie über Begleitung), dann die linke Hand;
  Akkord ab 0,3 s, gleicher Akkord innerhalb 1 s zählt einmal. Septakkorde dürfen ohne Quinte
  gespielt werden (Shell-Voicings, gilt auch live). Tonart über die ganze Aufnahme mit Alternativen
  und Abschnitten mit anderer Tonart; Stufen nach angegebener oder sicher geschätzter Tonart.
  Kennzahlen: Dauer, Noten, Tonumfang je Hand, Anschlagstärke (Verteilung pp–ff, ohne
  Computertastatur), Pedal (Anzahl, Anteil, Haltedauer), Notendichte über die Zeit, Tempo
  (mit Metronom: Abweichung vom Raster; ohne: grobe Autokorrelations-Schätzung je 20 s), Akkord-
  Häufigkeit mit Voicings, häufigste 2er- bis 4er-Folgen (Wiederholungen zusammengefasst).
- **Export** (`recording/exportData.ts`, `midiFile.ts`, `zip.ts`), einzeln oder als ZIP:
  - Standard-MIDI-Datei, Format 1, 960 PPQ: Spur 1 mit Titel, Tempo, Taktart, Markern; je
    MIDI-Kanal eine Spur (bei Split „Linke Hand“/„Rechte Hand“). Mit Metronom liegen die Schläge auf
    Vierteln (Takte stimmen in Logic), sonst 120 bpm mit exaktem Timing.
  - JSON (Format `prima-vista-recording`, `formatVersion` 1) mit Erklärtext und Feldbeschreibung,
    Kontext, Metronom, allen Ereignissen (ms, ggf. Schlag/Takt, deutscher Notenname, MIDI-Nummer,
    Anschlag, Kanal, Hand, Quelle), gepaarten Noten, Pedal, Akkorden, Tonart, Markern, Kennzahlen.
  - Markdown für den KI-Chat: zuerst ein Absatz für die KI (was die Daten sind, wie sie entstehen,
    Grenzen: kein Audio/Gesang, Handzuordnung/Akkorde/Tonart/Tempo abgeleitet), dann Kontext und
    Fragen, Kennzahlen, Tonart, Akkord-Zeitleiste (gekürzt ab 160 Akkorden), Häufigkeiten,
    Folgen (mit Stufen), Marker – kompakt, Details im JSON. Button „Zusammenfassung kopieren“.
- **Qualität:** Tests für Aufzeichnung, MIDI-Round-Trip (Datei wieder einlesen und vergleichen),
  Kennzahlen, Tempo, Akkordfolgen, Export, ZIP, Speicher und Wiederherstellung (fake-indexeddb)
  sowie eine 30-Minuten-Aufnahme (Auswertung in deutlich unter 5 s).
- Wissensebene: Abschnitt „Aufnehmen und analysieren“ in der Lektion „Freies Spiel“.

Ideen für später: Aufnahme als Notenbild (Quantisierung), Vergleich mehrerer Aufnahmen desselben
Stücks (Fortschritt), Übe-Tagebuch, Export direkt als Lektions-Aufgabe („spiel diese Stelle nach“).

## Teil 6: Adaptive Logik (geplant)

Abhängig von: einheitliche Statistik (vorhanden). Wirkt auf alle Modi.
- Gewicht = Lagen-Gewicht × adaptiver Faktor. Der Faktor ist ein `WeightModifier` pro
  Übungselement, berechnet aus den letzten Versuchen:
  - Fehlerquote (exponentiell gewichtet, neuere Versuche zählen mehr),
  - Langsamkeit (Reaktionszeit relativ zum Median aller Elemente des Modus),
  - Zeit seit „zuletzt geübt“ (wächst langsam bis zu einer Obergrenze),
  - Unbekannt-Bonus für nie geübte Elemente.
  - Übersprungene Aufgaben zählen gesondert (z. B. wie ein halber Fehler, einstellbar).
  - Versuche „mit Hilfe“ (Tipp) zählen gesondert: ein Treffer mit Tipp senkt den Faktor weniger
    als ein Treffer ohne Hilfe (eigener, einstellbarer Anteil).
- Parameter in den Einstellungen: Einfluss Fehler, Einfluss Langsamkeit, Erholungsrate
  (Halbwertszeit in Versuchen), Einfluss der Pause, minimaler/maximaler Faktor.
- Anzeige des aktuellen Faktors in der Statistik-Tabelle zur Feinjustierung.
- Stand: `exercises/adaptive.ts` setzt Fehlerquote (neuere Versuche zählen mehr, Tipp ½,
  Überspringen ¾), Langsamkeit relativ zum Median und Unbekannt-Bonus um; drei Stärken als
  Voreinstellung, Faktor in der Statistik sichtbar. Eingesetzt im Modus Akkordsymbole. Offen:
  Einsatz in allen übrigen Modi, frei einstellbare Parameter, Einfluss der Pause.
- Wissen: Erklärtext in den Einstellungen, wie die Parameter wirken (keine Lektion nötig).

## Teil 7: Abfolgen (geplant)

Abhängig von: 1, 3; optional 5.
- Progressionen: I–IV–V–I, I–vi–IV–V, ii–V–I, I–vi–ii–V, Moll-Kadenz, 12-Takt-Blues.
- Stimmführung: Für jeden Akkord werden alle Umkehrungen in Reichweite erzeugt und der Weg mit
  minimaler Gesamtbewegung (Summe der Halbtonabstände, gemeinsame Töne liegen bleiben) per
  dynamischer Programmierung gewählt.
- Melodische Phrasen (4–8 Töne): Regelbasierter Generator – überwiegend Sekundschritte, Sprünge
  nur auf Akkordtöne, nach großem Sprung Gegenbewegung, Schluss auf Grundton/Terz,
  Ambitus-Grenze. Seeded RNG für reproduzierbare Aufgaben.
- **Passagen-Generator** (neues Modul `passages/`): Pipeline Harmonieplan → Melodie → Rhythmus →
  Hände → Notation. Wird in 8, 9, 11, 13 erweitert.
- Ohne Tempo: Steps nacheinander; mit Tempo: Timing-Engine.
- Wissen: Lektion zu Kadenzen, Stimmführung und Phrasenbau; Tipp = nächste Funktion bzw.
  Richtung der Linie; Erklärung = Funktionsfolge (T–S–D–T), gemeinsame Töne, Leittonschritte.

## Teil 8: Vorauslesen und beide Hände (geplant)

Abhängig von: 7; 5 für die wandernde Variante.
- Vorauslesen: gespielte Noten werden ausgeblendet oder ein Lesefenster wandert mit; Renderer
  bekommt Mehrtakt-Layout und Sichtbarkeitsmaske pro Note.
- Beide Hände: zuerst gleichzeitige Töne in beiden Systemen, dann Melodie rechts + Begleitung links
  (Passagen-Generator mit zwei Stimmen).
- Steps bekommen dafür eine explizite Hand-/System-Zuordnung pro Ton; die automatische
  Zuordnung (C4-Grenze, Akkorde zusammenhalten) bleibt der Standard für einhändige Aufgaben.
- Wissen: Lektion zu Blickführung und Vorausschauen, Koordination beider Hände; Tipp = worauf als
  Nächstes achten; Erklärung = Lesefehler-Muster.

## Teil 9: Leadsheets und Voicings (geplant)

Abhängig von: 1, 3, 7.
- Leadsheet: Melodie notiert, Akkordsymbole darüber. Melodie exakt geprüft, linke Hand nach
  Tonklassen (der `PitchClassMatcher` aus Teil 5a, Lage egal); Symbole und Schreibweise aus
  `theory/chordSymbols.ts`.
- Voicings: Shell (1-3-7, 1-7-3), Rootless (A/B-Form, 3-5-7-9 / 7-9-3-5) über ii–V–I in allen
  Tonarten; Voicing-Katalog im Theorie-Kern.
- Wissen: Lektion zu Akkordsymbolen und Voicing-Typen; Tipp = Guide Tones (Terz/Septime);
  Erklärung = Aufbau des Voicings und Stimmführung im ii–V–I.

## Teil 10: Tonleitern (geplant)

Abhängig von: 1 (Katalog vorhanden).
- A: notierte Tonleiter auf-/abwärts spielen. B: nur Name, auswendig spielen, danach notiert zeigen.
- Freischaltung: Dur/Moll → Pentatonik/Blues → Kirchentonarten → Jazz-Tonleitern; freigeschaltet
  bei Trefferquote ≥ x % über n Versuche (einstellbar).
- Wissen: Die Lektion erklärt **jede Tonleiter** des Katalogs – was sie auszeichnet (Intervall-
  folge, charakteristischer Ton, z. B. die große Sexte in Dorisch), wie sie klingt und wofür man
  sie verwendet (Stil, Akkord, über den man sie spielt) – mit Notenbeispiel. Tipp = Fingersatz-
  bzw. Struktur-Hinweis (Ganz-/Halbtonfolge); Erklärung = Aufbau der konkreten Tonleiter.

## Teil 11: Gehörbildung (geplant)

Abhängig von: 5 (Audio-Engine), Inhalte aus 2, 3, 7.
- App spielt Intervall/Akkord/Phrase, ich spiele nach; danach notiert gezeigt. Gleicher Matcher
  wie in 2/3/7, Task ohne sichtbare Noten bis zur Antwort.
- Wissen: Lektion zu Hörstrategien (Bezugslieder, Funktion hören); Tipp = Bezugslied bzw.
  Klangcharakter; Erklärung wie in Teil 2/3/7.

## Teil 12: Gemischter Modus (geplant)

Abhängig von: allen fertigen Modi; 6 empfohlen.
- Modi mit Gewichten; jede Aufgabe zieht erst den Modus, dann das Element.
- „Tonart-Session“: eine Runde (n Aufgaben) in derselben Tonart über alle Modi.
- Wissen: nutzt Tipps, Erklärungen und Lektionen der beteiligten Modi.

## Teil 13: Prima-Vista-Modus (Fernziel)

Abhängig von: 5, 7, 8 (Passagen-Generator, beide Hände, Timing).
- Generierte kurze Stücke für beide Hände, einmal im Tempo ohne Anhalten, Auswertung am Ende
  (Tonhöhe, Timing, ausgelassene Noten).
- Später: MusicXML-Import in dasselbe Passagen-Modell; gemeinfreie Literatur (z. B. Bach-Choräle)
  als mitgelieferte Dateien.
- Wissen: Lektion zur Vorbereitung eines Blattspiels (Tonart, Takt, Muster, schwierige Stellen
  vorab erkennen); Erklärung = Auswertung mit den häufigsten Fehlerquellen.
