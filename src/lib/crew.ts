import deckDrone from "@/assets/crew/crew-deck-drone.webp";
import finishingTouches from "@/assets/crew/crew-finishing-touches.webp";
import bendingPanel from "@/assets/crew/crew-bending-panel.webp";

export type CrewPhoto = {
  src: string;
  alt: string;
  caption: string;
};

/**
 * Crew photos shown in the "Meet the crew" section (About page).
 * To add a photo: drop the image file into src/assets/crew/, import it
 * above, and add one entry below. See src/assets/crew/README.md.
 * Only real Roofer Masters crew photos — never stock or generated images.
 */
export const CREW_PHOTOS: CrewPhoto[] = [
  {
    src: deckDrone,
    alt: "Roofer Masters crew working across a stripped roof deck, drone view",
    caption: "The full crew on a tear-off, seen from our drone",
  },
  {
    src: finishingTouches,
    alt: "Roofer Masters crew spread across an underlayment-covered deck before inspection",
    caption: "Finishing touches before the inspection",
  },
  {
    src: bendingPanel,
    alt: "Roofer Masters crew member bending a standing-seam metal panel on a rooftop",
    caption: "Bending standing-seam panels on site",
  },
];
