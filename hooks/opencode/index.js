// index.js v1.0 — плагин OpenCode: хуки набора support-guard и skill-suggester
// Source: https://github.com/Nikolay-Shirokov/cc-1c-skills
//
// OpenCode не читает hooks/hooks.json — вместо команды на событиях Claude Code здесь
// серверный плагин (Plugin API V2, OpenCode 2.x). Ставится скриптом установки набора:
//
//   python scripts/switch.py opencode --project-dir <проект> --hooks
//
// Решения принимают те же модули, что и у хуков Claude Code, — их исполняет сам OpenCode,
// Node.js в проекте не нужен. Этот файл только находит хуки и привязывает обработчики
// к событиям; перевод событий — в adapter.mjs.

import { Plugin } from '@opencode/plugin';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHookHandlers } from './adapter.mjs';

const PLUGIN_ID = 'cc-1c-skills-hooks';
// Каталог хуков относительно этого файла: установленная копия (хуки лежат рядом
// с плагином), затем репозиторий набора (плагин в hooks/opencode/, хуки на уровень выше).
const HOOKS_DIRECTORY_REFERENCES = ['./hooks/', '../'];

async function loadHookModules() {
  for (const reference of HOOKS_DIRECTORY_REFERENCES) {
    const hooksDirectory = new URL(reference, import.meta.url);
    if (!existsSync(fileURLToPath(hooksDirectory))) continue;
    const [guard, suggester] = await Promise.all([
      import(new URL('support-guard.mjs', hooksDirectory).href),
      import(new URL('skill-suggester.mjs', hooksDirectory).href),
    ]);
    return { guard, suggester };
  }
  throw new Error(`Каталог хуков не найден рядом с плагином (искали: ${HOOKS_DIRECTORY_REFERENCES.join(', ')})`);
}

export default Plugin.define({
  id: PLUGIN_ID,
  async setup(ctx) {
    const hookModules = await loadHookModules();
    // Файлы-метки троттлинга подсказок — в своём каталоге, чтобы убирать вместе с плагином.
    const throttleDirectory = mkdtempSync(join(tmpdir(), 'cc-1c-skills-suggest-'));
    const handlers = createHookHandlers(
      {
        guard: hookModules.guard.processInput,
        suggester: hookModules.suggester.processInput,
      },
      {
        throttleDirectory,
        reportError: (error) => console.error('[cc-1c-skills-hooks]', error),
      });
    // id сессии → её каталог: от него считаются пути из оценки прав и ищется .v8-project.json.
    // Каталог сессии может отличаться от каталога плагина (сессия в подкаталоге или worktree).
    const sessionDirectories = new Map();

    async function resolveSessionDirectory(sessionID) {
      const cachedDirectory = sessionDirectories.get(sessionID);
      if (cachedDirectory) return cachedDirectory;
      let directory = ctx.location.directory;
      try {
        directory = (await ctx.session.get({ sessionID })).location?.directory || directory;
      } catch {
        // сессия недоступна — остаётся каталог, в который загружен плагин
      }
      sessionDirectories.set(sessionID, directory);
      return directory;
    }

    await ctx.permission.hook('evaluate', async (event) => {
      handlers.onPermissionEvaluate(event, await resolveSessionDirectory(event.sessionID));
    });
    await ctx.tool.hook('execute.after', (event) => handlers.onToolExecuteAfter(event));

    return () => rmSync(throttleDirectory, { recursive: true, force: true });
  },
});
