import avatar0 from "../../assets/coco/avatars/duck.webp";
import avatar1 from "../../assets/coco/avatars/chick.webp";
import avatar2 from "../../assets/coco/avatars/dog.webp";
import avatar3 from "../../assets/coco/avatars/cat.webp";
import avatar4 from "../../assets/coco/avatars/zebra.webp";
import avatar5 from "../../assets/coco/avatars/red-panda.webp";
import avatar6 from "../../assets/coco/avatars/bear.webp";
import avatar7 from "../../assets/coco/avatars/goose.webp";
import avatar8 from "../../assets/coco/avatars/pig.webp";
import avatar9 from "../../assets/coco/avatars/cow.webp";
import avatar10 from "../../assets/coco/avatars/horse.webp";
import avatar11 from "../../assets/coco/avatars/deer.webp";
import avatar12 from "../../assets/coco/avatars/sheep.webp";
import avatar13 from "../../assets/coco/avatars/eagle.webp";
import avatar14 from "../../assets/coco/avatars/giraffe.webp";
import avatar15 from "../../assets/coco/avatars/elephant.webp";
import avatar16 from "../../assets/coco/avatars/tiger.webp";
import avatar17 from "../../assets/coco/avatars/wolf.webp";
import avatar18 from "../../assets/coco/avatars/rabbit.webp";
import avatar19 from "../../assets/coco/avatars/penguin.webp";
import type { BuiltInAvatarId } from "../../../../coco/teammates.js";

export type BuiltInAvatarItem = {
  id: BuiltInAvatarId;
  label: string;
  src: string;
};

export const BUILT_IN_AVATARS: readonly BuiltInAvatarItem[] = [
  { id: "duck", label: "Duck", src: avatar0 },
  { id: "chick", label: "Chick", src: avatar1 },
  { id: "dog", label: "Dog", src: avatar2 },
  { id: "cat", label: "Cat", src: avatar3 },
  { id: "zebra", label: "Zebra", src: avatar4 },
  { id: "red-panda", label: "Panda", src: avatar5 },
  { id: "bear", label: "Bear", src: avatar6 },
  { id: "goose", label: "Gosling", src: avatar7 },
  { id: "pig", label: "Pig", src: avatar8 },
  { id: "cow", label: "Cow", src: avatar9 },
  { id: "horse", label: "Horse", src: avatar10 },
  { id: "deer", label: "Deer", src: avatar11 },
  { id: "sheep", label: "Lamb", src: avatar12 },
  { id: "eagle", label: "Eagle", src: avatar13 },
  { id: "giraffe", label: "Giraffe", src: avatar14 },
  { id: "elephant", label: "Elephant", src: avatar15 },
  { id: "tiger", label: "Tiger", src: avatar16 },
  { id: "wolf", label: "Wolf", src: avatar17 },
  { id: "rabbit", label: "Rabbit", src: avatar18 },
  { id: "penguin", label: "Penguin", src: avatar19 },
];

const BUILT_IN_AVATAR_MAP = new Map<string, string>(
  BUILT_IN_AVATARS.map(item => [item.id, item.src]),
);

export function builtInAvatarSrc(id?: string): string | undefined {
  return id ? BUILT_IN_AVATAR_MAP.get(id) : undefined;
}
