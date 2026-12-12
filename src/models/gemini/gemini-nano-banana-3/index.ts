import { combination as google } from "./google";
import { combination as openrouter } from "./openrouter";
import { combination as runware } from "./runware";
import { combination as comfy } from "./comfy";
import { combination as fal } from "./fal";
import { withImageTasks } from "./tasks";

export const combinations = [google, openrouter, runware, comfy, fal].map(withImageTasks);
