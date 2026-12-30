<!--
  Lektion „Freies Spiel“.
-->

# Freies Spiel

## Was du hier siehst

Spiel, was du willst – die App zeigt live, was gerade klingt: die Noten im Klaviersystem, den Akkord mit seinen Tönen und seiner Formel, wie er gegriffen ist und welche Rolle er in der Tonart spielt. Es gibt keine Aufgaben und keine Wertung.

## Warum das beim Lernen hilft

Beim Blattspiel liest du Noten und machst daraus Musik. Hier geht es umgekehrt: Du hörst und spürst einen Griff und siehst sofort, wie er heißt und wie er notiert wird. So verknüpfen sich Hand, Ohr und Notenbild – zum Beispiel, wenn du eine Begleitung improvisierst und wissen willst, welche Akkorde du da eigentlich spielst.

## Wie die Akkorderkennung arbeitet

Die App sammelt die **Tonklassen** aller klingenden Töne (welche Oktave, ist egal) und sucht Akkorde, die genau diese Töne enthalten. Gibt es mehrere Deutungen, gewinnt die, deren **Grundton im Bass** liegt.

```noten
system: treble
noten: C4+E4+G4+A4 A3+C4+E4+G4
text: Dieselben Töne – mit C im Bass „C6“, mit A im Bass „Am7“
```

Andere Deutungen stehen klein darunter („auch deutbar als …“). Liegt ein anderer Akkordton im Bass, erscheint ein **Slash-Akkord** wie „C/E“. Bei None- und Undezim-Akkorden darf die Quinte fehlen. Zwei Töne werden als **Intervall** benannt, ein einzelner Ton mit seiner Oktave.

## Lage und Spannweite

- **Lage:** welcher Akkordton im Bass liegt, ob **eng** (alles innerhalb einer Oktave) oder **weit** gegriffen, ob die Quinte fehlt und welche Töne **verdoppelt** sind.
- **Spannweite:** vom tiefsten zum höchsten Ton – und ob das mit einer Hand greifbar ist.

## Linke und rechte Hand

Teilt dein Keyboard die Tastatur in zwei Zonen, die auf **verschiedenen MIDI-Kanälen** senden (Split), erkennt die App die Hände sicher. Ohne Split schätzt sie: Ist ein Griff zu weit für eine Hand, trennt sie an der größten Lücke. Für jede Hand siehst du eine eigene Deutung – etwa „C in Oktaven“ links und „Em7“ rechts, zusammen also „Cmaj9“.

## Tonart, Stufe und Funktion

Aus den Tönen, die du in letzter Zeit gespielt hast, schätzt die App die **Tonart** (je mehr du spielst, desto sicherer). Alternativ stellst du sie fest ein. Dann siehst du zu jedem Akkord seine **Stufe** und **Funktion** – „V7 · D⁷“ – und erkennt **Zwischendominanten**: A7 in C-Dur ist „V7/ii“, die Dominante zu Dm.

## Passende Tonleitern

Zu jedem erkannten Akkord nennt die App Tonleitern auf seinem Grundton, die alle Akkordtöne enthalten – über Dm7 zum Beispiel Dorisch und natürliches Moll. Ein guter Startpunkt zum Improvisieren.

## Verlauf

Hältst du einen Akkord einen Moment, landet er im **Verlauf** – mit Stufe, wenn eine Tonart bekannt ist. So siehst du deine Akkordfolge, etwa ii – V – I.

## Pedal

Mit dem **Sustain-Pedal** gehaltene Töne zählen mit, solange es gedrückt ist – wie beim echten Klang. In den Einstellungen lässt sich das abschalten.

## Aufnehmen und analysieren

Mit **R** (oder dem Button im Bereich „Aufnahme“) nimmst du dein Spiel auf – auf Wunsch erst ab der ersten Note und mit automatischem Stopp nach einer Pause. Mit dem **Komma** setzt du Marker, etwa „hier unsicher“ oder „neuer Teil“. Läuft das **Metronom** mit, misst die App später, wie genau du im Takt bist.

Unter „Angaben zur Aufnahme“ trägst du ein, was du gespielt hast und was du wissen möchtest („Wirkt meine linke Hand eintönig?“). Nach der Aufnahme kannst du sie anhören – über dein Keyboard oder einen einfachen Klavierklang – und exportieren:

- **Zusammenfassung kopieren:** ein kompakter Text mit Kennzahlen, Akkordfolgen und deinen Fragen, gedacht zum Einfügen in einen KI-Chat.
- **JSON:** alle Rohdaten für eine genaue Analyse.
- **MIDI:** zum Öffnen in Logic Pro oder einem anderen Programm.

Die Aufnahmen bleiben in deinem Browser. Nichts verlässt das Gerät, außer du exportierst es.

