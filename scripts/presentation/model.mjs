// The deployed model owns the public identifiers. Do not infer them from column spelling.
import { openModel } from '../../vendors/dari/packages/dari-model/src/telora-model.ts';

// Build against the bare model, even if a catalog from the previous release is present.
const bridge = await openModel(process.argv[2], 'Sqlite', false);
try {
  const { model } = bridge;
  const datasets = Object.values(model.datasets).map(dataset => ({
    id: dataset.id, symbol: dataset.symbol,
    members: Object.values(dataset.members).map(member => {
      const type = member.type.kind === 'option' ? member.type.inner : member.type;
      return { id: member.id, symbol: member.symbol, variants: type?.codec?.variants };
    }),
  }));
  process.stdout.write(JSON.stringify({ datasets, overrides: model.displayLabels ?? [] }));
} finally {
  await bridge.close();
}
