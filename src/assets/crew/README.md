# Crew photos

Real photos of the Roofer Masters crew, shown in the "Meet the crew"
section of the About page.

## Adding a crew photo

1. Save the photo in this folder (`src/assets/crew/`), WebP format if
   possible, at least 1000px on the long edge.
2. Open `src/lib/crew.ts`, import the new file at the top, and add one
   entry to `CREW_PHOTOS` with:
   - `alt` — a plain description of what the photo shows (used by
     screen readers and search engines)
   - `caption` — the short line shown on the photo
3. That's it — the About page picks it up automatically.

Only real Roofer Masters crew photos belong here. No stock photos and
no generated images — visitors can tell, and the real crew is the
whole point of the section.
