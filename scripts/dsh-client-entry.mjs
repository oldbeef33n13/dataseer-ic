import { mount as render } from '../vendors/dataseer-ui/apps/dsh/interaction.mjs';
import { preferences } from '../vendors/dataseer-ui/apps/dsh/theme.mjs';

// The old IC palette editor saved a full color sequence. Carry only layout
// settings into Classic, leaving the original profile available for rollback.
const initialized = new WeakSet();
function migrateClassic(win) {
  if (initialized.has(win)) return;
  initialized.add(win);
  for (const scheme of ['light', 'dark']) {
    const oldKey = 'dsh.appearance.v1.dataseer-ic.' + scheme;
    const key = 'dsh.appearance.v1.dataseer-ic.classic.' + scheme;
    try {
      const storage = win.localStorage;
      // A reset removes the new profile. Never restore old settings after a reset.
      if (storage.getItem(key + '.migrated')) continue;
      const previous = storage.getItem(oldKey);
      if (previous === null) continue;
      const { primary, palette, ...layout } = preferences(JSON.parse(previous));
      if (!Object.keys(layout).length) continue;
      if (storage.getItem(key) === null) storage.setItem(key, JSON.stringify(layout));
      storage.setItem(key + '.migrated', '1');
    } catch {
      // Storage may be blocked or the legacy preference invalid. Use the host defaults.
    }
  }
}

export function mount(element, payload, status, drill, host) {
  if (host.theme?.preferenceKey === 'dataseer-ic.classic') migrateClassic(element.ownerDocument.defaultView);
  return render(element, payload, status, drill, host);
}
