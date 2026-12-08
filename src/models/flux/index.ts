import { combinations as flux31ImageCombinations } from "./flux-3-1-image";
import { combinations as flux3ImageCombinations } from "./flux-3-image";
import { combinations as flux3ImageKleinCombinations } from "./flux-3-image-klein";

export const fluxCombinations = [...flux31ImageCombinations, ...flux3ImageCombinations, ...flux3ImageKleinCombinations];
