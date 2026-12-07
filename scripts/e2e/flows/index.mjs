import { flows as session } from "./session.mjs";
import { flows as apps } from "./apps.mjs";
import { flows as doku } from "./doku.mjs";
import { flows as tickets } from "./tickets.mjs";
import { flows as misc } from "./misc.mjs";

// Reihenfolge nach Nummer; "late" (Abmelden) läuft zuletzt.
const all = [...session, ...apps, ...doku, ...tickets, ...misc].sort((a, b) => a.nr - b.nr);
export const flows = [...all.filter((f) => !f.late), ...all.filter((f) => f.late)];
