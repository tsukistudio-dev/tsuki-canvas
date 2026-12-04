// Small JSON stores for characters and presets.
import fs from 'node:fs';
import { newId } from './history.js';

export function jsonStore(file) {
  const read = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return []; } };
  const write = (v) => fs.writeFileSync(file, JSON.stringify(v, null, 2));
  return {
    list: read,
    get: (id) => read().find((x) => x.id === id),
    upsert(item) {
      const all = read();
      if (!item.id) item.id = newId();
      const i = all.findIndex((x) => x.id === item.id);
      if (i >= 0) all[i] = { ...all[i], ...item }; else all.push(item);
      write(all);
      return item;
    },
    remove(id) { write(read().filter((x) => x.id !== id)); },
  };
}
