// Keep Week 14 app/ mirror in sync with root frontend after editing source files.
import { cp, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
const root = resolve(import.meta.dirname,'..');
const app = resolve(root,'app');
await mkdir(app,{recursive:true});
for (const name of ['src','public','index.html','package.json','package-lock.json','vite.config.js']) {
  await cp(resolve(root,name),resolve(app,name),{recursive:true,force:true});
}
console.log('Week 14 app/ mirrored from root.');
