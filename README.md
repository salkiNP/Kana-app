# Kana-app

En webbapp för att öva japanska: hiragana, katakana och kanji (JLPT N5).

- Quiz, skrivövning och flashkort
- Exempelord för varje kanji, med uppläsning
- Tecken du svarar fel på kommer tillbaka oftare
- Skriv tecknen: genomgång av streckordning och riktning, spårning och skrivtest
- Fungerar offline och kan läggas på hemskärmen (Safari → Dela → Lägg till på hemskärmen)

Appen ligger i `public/` och publiceras med Netlify. Inga byggsteg behövs.

## Profiler och synk

Familjemedlemmar har egna profiler med en fyrsiffrig PIN-kod. Framstegen sparas på servern (Netlify Blobs) och följer med mellan enheter. Appen fungerar även offline och synkar när den får kontakt igen.

- Serverkoden finns i `netlify/functions/api.mjs` (alla anrop under `/api/`).
- För att skapa, byta PIN på eller ta bort profiler krävs huvudlösenordet.
- Huvudlösenordet sätts som miljövariabeln **`MASTER_PASSWORD`** i Netlify (Project configuration → Environment variables, scope: Functions). Det ska aldrig skrivas in i koden, eftersom repot är publikt.
- Fem felaktiga PIN-försök spärrar profilen en stund. Fem felaktiga huvudlösenord spärrar i 15 minuter.

## Källor

Streckordningen i `strokes.json` kommer från [KanjiVG](https://kanjivg.tagaini.net) av Ulrich Apel m.fl., licensierad under [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/). Filen är en bearbetning (utdrag av streckbanor) och delas under samma licens.
