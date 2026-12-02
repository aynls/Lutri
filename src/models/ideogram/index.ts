import { ideogram40Combinations } from "./ideogram-4.0";
import { ideogram45Combinations } from "./ideogram-4.5";
import { ideogram46Official } from "./ideogram-4.6/ideogram";

export const ideogramCombinations = [...ideogram40Combinations, ...ideogram45Combinations, ideogram46Official];
