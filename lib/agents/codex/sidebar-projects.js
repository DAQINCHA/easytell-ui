import { execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import { basename, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

async function repository(cwd) {
  try {
    const path = await realpath(cwd);
    const git = async (...args) => (await run('git', args, {cwd: path, timeout: 1500})).stdout.trim();
    const [root, common] = (await git('rev-parse', '--path-format=absolute', '--show-toplevel', '--git-common-dir')).split(/\r?\n/);
    if (!root || !common) return null;
    const origin = await git('config', '--get', 'remote.origin.url').catch(() => '');
    return {common, origin, folder: basename(root), subdir: relative(root, path)};
  } catch {
    return null;
  }
}

function matchProject(repo, roots, hint) {
  const matches = roots.local.get(repo.common) || (repo.origin && roots.remote.get(repo.origin)) || [];
  let best = null, score = Infinity;
  for (const {project, git, managed} of matches) {
    const sameFolder = repo.folder === git.folder;
    let rank = 5;
    if (git.subdir === repo.subdir) rank = sameFolder ? 0 : 1;
    else if (project.id === hint) rank = 2;
    else if (!git.subdir) rank = sameFolder ? 3 : 4;
    // A regular checkout wins over any managed worktree of the same repository.
    if (managed) rank += 6;
    if (rank < score) {
      best = project;
      score = rank;
    } else if (managed && rank === score && project.id !== best?.id) {
      best = null;
    }
  }
  return best;
}

export function createSidebarProjects(request, readRepo = repository) {
  let listing, expires = 0;
  // An in-flight lookup keeps its own generation when a project changes.
  const fresh = () => ({cache:new Map(), hints:new Map()});
  let scope = fresh();

  async function listProjects() {
    const byId = new Map(), byPath = new Map();
    let cursor;
    do {
      const page = await request('project/list', {limit: 100, cursor});
      for (const project of page.data) {
        byId.set(project.id, project);
        for (const {path} of project.roots) {
          const key = resolve(path);
          if (!byPath.has(key)) byPath.set(key, project);
        }
      }
      cursor = page.nextCursor;
    } while (cursor);
    return {byId, byPath};
  }

  async function metadata(paths, now, cache) {
    const data = new Map();
    async function worker() {
      while (paths.length) {
        const path = paths.pop();
        let entry = cache.get(path);
        if (!entry || entry.expires <= now) {
          entry = {expires: now + 60000, value: readRepo(path)};
          cache.set(path, entry);
        }
        data.set(path, await entry.value);
      }
    }
    await Promise.all(Array.from({length: Math.min(4, paths.length)}, worker));
    return data;
  }

  async function group(threads, codexHome) {
    if (!threads.length) return threads;
    const {cache, hints} = scope;
    const now = Date.now();
    if (now >= expires) {
      expires = now + 30000;
      listing = listProjects().catch(() => null);
      for (const [path, entry] of cache) if (entry.expires <= now) cache.delete(path);
    }
    const projects = await listing;
    if (!projects?.byId.size) return threads;
    const {byId, byPath} = projects;
    const worktrees = resolve(codexHome, 'worktrees') + sep;
    const pending = new Set();
    const rows = threads.map(thread => {
      const path = thread.cwd && resolve(thread.cwd);
      const projectless = thread.projectless || thread.workspaceKind === 'projectless';
      const project = byId.get(thread.projectId) || (!projectless && byPath.get(path));
      const lookup = !project && !projectless && path?.startsWith(worktrees);
      if (lookup) pending.add(path);
      return {thread, path, project, lookup};
    });
    if (pending.size) {
      let roots = projects.roots;
      const rebuild = !roots || roots.expires <= now || roots.base !== worktrees;
      const data = await metadata(rebuild ? [...pending, ...byPath.keys()] : [...pending], now, cache);
      if (rebuild) {
        const candidates = [];
        let until = Infinity;
        for (const [path, project] of byPath) {
          until = Math.min(until, cache.get(path)?.expires || now);
          const git = data.get(path);
          if (git) candidates.push({project, git, managed: path.startsWith(worktrees)});
        }
        roots = projects.roots = {
          base: worktrees, expires: until,
          local: Map.groupBy(candidates, c => c.git.common),
          remote: Map.groupBy(candidates.filter(c => !c.managed && c.git.origin), c => c.git.origin)
        };
      }
      for (const row of rows) {
        if (!row.lookup) continue;
        const hint = hints.get(row.thread.id);
        const git = data.get(row.path);
        row.project = git ? matchProject(git, roots, hint) : byId.get(hint);
        if (row.project) hints.set(row.thread.id, row.project.id);
      }
    }
    return rows.map(({thread, project}) => project
      ? {...thread, sidebarProject: {id: project.id, name: project.name}}
      : thread);
  }

  return {group, invalidate() { expires = 0; scope = fresh(); }};
}
