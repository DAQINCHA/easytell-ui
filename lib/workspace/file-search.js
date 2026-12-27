import { inside, privatePath, visibleChild } from './folder-service.js';
import { readdir, realpath } from 'node:fs/promises';
import { resolve } from 'node:path';

const skippedDirectories = new Set(['.git', '.hg', '.svn', 'node_modules', '.next', 'dist', 'build', 'coverage', '.cache', '.turbo', 'vendor']);

export async function searchWorkspaceFiles(root, query, options = {}) {
  const allowedRoots = options.allowedRoots || [];
  const limit = Math.max(1, Math.min(options.limit || 30, 100));
  const needle = String(query || '').trim().toLowerCase();
  if (!needle) return [];
  const requested = resolve(root);
  if (privatePath(requested)) throw new Error('Workspace path is outside allowed roots');
  const workspace = await realpath(requested);
  const boundaries = await Promise.all(allowedRoots.map(path => realpath(resolve(path))));
  if (privatePath(workspace) || (boundaries.length && !boundaries.some(boundary => inside(workspace, boundary)))) {
    throw new Error('Workspace path is outside allowed roots');
  }

  const matches = [];
  const queue = [{directory:workspace, prefix:''}];
  let visited = 0;
  for (let i = 0; i < queue.length && visited < 5000; i++) {
    const {directory, prefix} = queue[i];
    let entries;
    try { entries = await readdir(directory, { withFileTypes: true }); }
    catch { continue; }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (++visited > 5000) break;
      const folder = entry.isDirectory();
      if (folder ? entry.name.startsWith('.') || skippedDirectories.has(entry.name) : !entry.isFile()) continue;
      const path = prefix + entry.name;
      const lowerPath = path.toLowerCase(), match = lowerPath.includes(needle);
      if (!folder && !match) continue;
      const fullPath = visibleChild(directory, entry);
      if (!fullPath || !inside(fullPath, workspace)) continue;
      if (folder) queue.push({directory:fullPath, prefix:path + '/'});
      if (!match) continue;
      const name = prefix ? entry.name.toLowerCase() : lowerPath;
      const score = name === needle ? 0 : name.startsWith(needle) ? 1 : name.includes(needle) ? 2 : 3;
      matches.push({path, kind:folder ? 'folder' : 'file', score});
    }
  }
  return matches.sort((a, b) => a.score - b.score || a.path.length - b.path.length || a.path.localeCompare(b.path))
    .slice(0, limit).map(({path,kind}) => ({path,kind}));
}
