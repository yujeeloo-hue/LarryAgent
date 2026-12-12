import attachments from "../../assets/composer-menu/attachments.svg?raw";
import auto from "../../assets/composer-menu/auto.svg?raw";
import autoV2 from "../../assets/composer-menu/auto-v2.svg?raw";
import bypass from "../../assets/composer-menu/bypass.svg?raw";
import customGraphs from "../../assets/composer-menu/custom-graphs.svg?raw";
import effort from "../../assets/composer-menu/effort.svg?raw";
import image from "../../assets/composer-menu/image.svg?raw";
import infinite from "../../assets/composer-menu/infinite.svg?raw";
import safe from "../../assets/composer-menu/safe.svg?raw";
import selfLearning from "../../assets/composer-menu/self-learning.svg?raw";
import workflow from "../../assets/composer-menu/workflow.svg?raw";
import ask from "../../assets/library/graph-ask.svg?raw";
import plan from "../../assets/library/graph-plan.svg?raw";

const artwork = {
  attachments,
  auto,
  autoV2,
  ask,
  bypass,
  customGraphs,
  effort,
  image,
  infinite,
  plan,
  safe,
  selfLearning,
  workflow,
};

export type ComposerMenuIcon = keyof typeof artwork;

export function createComposerMenuIcon(name: ComposerMenuIcon, size = 16): HTMLImageElement {
  const icon = document.createElement("img");
  icon.src = `data:image/svg+xml,${encodeURIComponent(artwork[name])}`;
  icon.width = size;
  icon.height = size;
  icon.alt = "";
  icon.draggable = false;
  icon.setAttribute("aria-hidden", "true");
  return icon;
}
