"""Create an offline, reviewable IC presentation package from trusted local metadata."""
from collections import Counter, defaultdict
from hashlib import sha256
from io import BytesIO
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo
import argparse
import json
import subprocess
from tempfile import TemporaryDirectory

import yaml

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
MODEL = ROOT / 'vendors/lab-ontology/icloud_model'
SOURCE = ROOT / 'doc/metadata'
OUTPUT = MODEL / 'presentation'
PREVIEW = ROOT / 'doc/presentation'
LOCALES = ('zh-CN', 'en-US')
UNITS = dict(percent='%', megabyte='MB', bytes_per_second='B/s', decibel_milliwatt='dBm',
             degree_celsius='°C', byte='B', watt='W', bits_per_second='bps', megabits_per_second='Mbps',
             one='', kilobits_per_second='Kbps', kilobyte='KB', day='d', hertz='Hz', millisecond='ms',
             gigabits_per_second='Gbps')


def strict_pairs(pairs):
    obj = {}
    for key, value in pairs:
        if key in obj:
            raise ValueError(f'Duplicate key {key}')
        obj[key] = value
    return obj


def parse_json(text):
    return json.loads(text, object_pairs_hook=strict_pairs)


def read_json(path):
    return parse_json(path.read_bytes())


def compact(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'), allow_nan=False)


def source_signature(path):
    # Text sources may be checked out with CRLF on Windows and LF on Linux.
    return sha256(path.read_bytes().replace(b'\r\n', b'\n')).hexdigest()


def need(condition, message):
    if not condition:
        raise ValueError(message)


def read_sources():
    datasets, relations, fields, origins, supplemental = {}, {}, {}, {}, []
    languages = {loc: dict(datasets={}, fields={}, enums={}, relations={}) for loc in LOCALES}
    alarm_en = read_json(HERE / 'alarm-en.json')
    rel_en = read_json(HERE / 'relation-en.json')
    zh, en = languages.values()

    def name_pair(group, key, row, supplement=None):
        cn, english = row['businessName_cn'], row.get('businessName')
        if not english:
            english = alarm_en.get(supplement)
            supplemental.append(key)
        need(cn and english, 'Missing label for ' + key)
        zh[group][key], en[group][key] = cn, english

    for path in sorted(SOURCE.glob('*.yaml'), key=lambda f: f.name):
        obj = yaml.load(path.read_bytes(), Loader=getattr(yaml, 'CSafeLoader', yaml.SafeLoader))
        name = obj['name']
        origins[path.name] = source_signature(path)
        if path.name.endswith('.relation.yaml'):
            need(name not in relations, 'Duplicate relationship ' + name)
            relations[name] = dict(source=obj['sourceEntityName'], target=obj['targetEntityName'],
                                   cardinality=obj['cardinality'], file=path.name)
            zh['relations'][name] = obj['description']
            if not obj.get('descriptionEn'):
                supplemental.append(name)
            en['relations'][name] = obj.get('descriptionEn') or rel_en[name]
            continue
        need(path.name.endswith('.logical.yaml') and name not in datasets, 'Unexpected input ' + path.name)
        datasets[name] = path.name
        name_pair('datasets', name, obj, name if name == 'AlarmRecord' else None)
        for field in obj['schema']['fields']:
            key = name + '.' + field['name']
            need(key not in fields and '.' not in field['name'], 'Invalid field ' + key)
            name_pair('fields', key, field, field['name'] if name == 'AlarmRecord' else None)
            fields[key] = field
            properties = field.get('properties') or {}
            for prop in ('dte.enum.values', 'ui', 'dte.timeFormat'):
                if prop in properties and prop in field:
                    need(properties[prop] == field[prop], 'Conflicting ' + prop + ' on ' + key)
                elif prop in properties:
                    field[prop] = properties[prop]
            if 'dte.enum.values' not in field:
                continue
            items = parse_json(field['dte.enum.values'])
            need(isinstance(items, list) and len({compact(item['value']) for item in items}) == len(items),
                 'Invalid enum ' + key)
            for lang, desc in [(zh, 'valueDesc_cn'), (en, 'valueDesc')]:
                lang['enums'][key] = [dict(value=item['value'], label=item[desc]) for item in items]
    for rel in relations.values():
        need(rel['source'] in datasets and rel['target'] in datasets, rel['file'])
    return datasets, relations, fields, languages, origins, supplemental


def format_rules(fields, generation, issues):
    by_column = defaultdict(set)
    for ds in generation['datasets']:
        for column in ds['fields']:
            if column['time']:
                time = column['time']
                by_column[ds['table'] + '.' + column['column']].add((time['encoding'], time['semantics']))
    rules, visual, events = {}, {}, {}
    for key, field in fields.items():
        ui = parse_json(field.get('ui', '{}'))
        if not isinstance(ui, dict):
            issues['invalidUi'].append(key)
            ui = {}
        if ui.get('event'):
            # Preserve the reference for review. A metadata event is not a host action.
            events[key] = ui['event']
        hint = {k: ui[k] for k in ('displayPriority', 'alias') if k in ui}
        if hint:
            visual[key] = hint
        storage = field['type']['type']
        rule = dict(storage=storage, role=field['columnType'])
        if 'unitName' in field:
            unit = field['unitName']
            need(unit in UNITS, 'Unknown unit on ' + key)
            rule.update(unitName=unit, unitType=field['unitType'])
            if storage == 'string':
                issues['unitOnText'].append(key)
        if 'valueFormat' in ui:
            fmt = ui['valueFormat'].copy()
            need(fmt['type'] in ('number', 'percentage', 'bitRate', 'byte', 'time'), key)
            if 'format' in fmt:
                fmt['format'] = ' '.join(fmt['format'].split())
            if fmt.get('unit') == 'mb' and field.get('unitName') == 'megabyte':
                fmt['unit'] = 'MB'
            if 'rate' in fmt:
                need(fmt['rate'] == '8' and field.get('unitName') == 'bytes_per_second', key)
                fmt['rate'] = 8
            if fmt['type'] == 'percentage':
                need(field.get('unitName') == 'one', 'Unproven fraction ' + key)
            rule['valueFormat'] = fmt
        if 'dte.timeFormat' in field:
            source = field['dte.timeFormat']
            if 'valueFormat' in rule and rule['valueFormat'].get('format') != source:
                rule['sourceTimeFormat'] = source
                issues['timeFormatConflict'].append(key)
            rule.setdefault('valueFormat', dict(type='time', format=source))
        if len(by_column[key]) == 1:
            encoding, semantics = next(iter(by_column[key]))
            rule.update(timeEncoding=encoding, timeSemantics=semantics)
        elif rule['role'] == 'timestamp' or rule.get('valueFormat', {}).get('type') == 'time':
            issues['timeEncodingMissing'].append(key)
        if 'dte.enum.values' in field:
            entries = parse_json(field['dte.enum.values'])
            if not entries:
                issues['emptyEnum'].append(key)
            elif any(type(e['value']) != {'integer': int, 'long': int, 'string': str, 'enum': str}.get(storage)
                     for e in entries):
                issues['enumCodeType'].append(key)
        rules[key] = rule
    return rules, visual, events


def model_labels(model, generation, languages, issues):
    # Match stable public members via the physical column from the generation contract.
    symbols = {d['id']: d['symbol'] for d in model['datasets']}
    members = {(d['id'], m['id']): m for d in model['datasets'] for m in d['members']}
    tables = {d['id']: d['table'] for d in generation['datasets']}
    need(set(tables) == set(symbols), 'Model and generation contract differ')
    overrides = {(item['dataset'], item['member']): item for item in model['overrides']}
    multiplicity = Counter((d['dataset'], d['column']) for d in generation['dimensions'] if not d['computed'])
    zh, en = languages.values()
    links, labels = {}, []
    seen = set()
    for dimension in generation['dimensions']:
        dataset, member = dimension['dataset'], dimension['id']
        table, column = tables[dataset], dimension['column']
        public = members[dataset, member]
        seen.add((dataset, member))
        pair = symbols[dataset], public['symbol']
        key, field = '::'.join(pair), table + '.' + column
        if field not in zh['fields']:
            issues['missingColumn'].append(dict(symbol=key, source=field))
            continue
        if pair in overrides:
            label = overrides[pair]
            origin = 'model'
        elif dimension['computed'] or multiplicity[dataset, column] > 1:
            issues['computed' if dimension['computed'] else 'ambiguous'].append(dict(symbol=key, source=field))
            continue
        else:
            origin = 'metadata'
            label = dict(dataset=pair[0], member=pair[1], zh=zh['fields'][field], en=en['fields'][field])
            if zh['enums'].get(field) and public.get('variants') and field not in issues['enumCodeType']:
                def dictionary(lang):
                    items = lang['enums'][field]
                    resolved = {compact(item['value']): item['label'] for item in items}
                    need(len(resolved) == len(items), 'Duplicate enum code for ' + field)
                    return resolved
                cn_codes, en_codes = dictionary(zh), dictionary(en)
                need(cn_codes.keys() == en_codes.keys(), 'Mismatched enum codes for ' + field)
                by_wire = {code: (value, en_codes[code]) for code, value in cn_codes.items()}
                values = []
                for item in dimension['values']:
                    if item['id'] not in public['variants']:
                        continue
                    wires = [compact(v) for w in item['wires'] for v in w.values()]
                    names = {by_wire.get(v) for v in wires}
                    if len(names) == 1 and None not in names:
                        cn, english = next(iter(names))
                        values.append(dict(value=item['id'], zh=cn, en=english))
                    else:
                        issues['unresolvedVariant'].append(key + '::' + item['id'])
                if values:
                    label['values'] = values
        need(key not in links, 'Duplicate member ' + key)
        links[key] = dict(source=field, labelOrigin=origin)
        labels.append(label)
    for ds, mid in sorted(set(members) - seen):
        issues['noLineage'].append(symbols[ds] + '::' + members[ds, mid]['symbol'])
    used = set(tables.values())
    issues['outsideModel'] = sorted(set(zh['datasets']) - used)
    need(len(links) + sum(len(issues[k]) for k in ['computed', 'missingColumn', 'ambiguous', 'noLineage']) == len(members),
         'Unaccounted member')
    return links, labels



def dump_yaml(data):
    text = yaml.safe_dump(data, allow_unicode=True, sort_keys=False, width=110)
    loaded = yaml.load(text, Loader=getattr(yaml, 'CSafeLoader', yaml.SafeLoader))
    need(compact(data) == compact(loaded), 'YAML did not round-trip')
    return text.encode()


def generate(model_path):
    contract_path = MODEL / 'data/generation-contract.json'
    generation = read_json(contract_path)['model']
    model = parse_json(subprocess.check_output(['node', HERE / 'model.mjs', model_path], cwd=ROOT))
    datasets, relations, fields, languages, origins, supplemental = read_sources()
    issues = defaultdict(list)
    rules, visual, events = format_rules(fields, generation, issues)
    links, labels = model_labels(model, generation, languages, issues)
    source_tables = {d['id']: d['table'] for d in generation['datasets']}
    models = {d['symbol']: source_tables[d['id']] for d in model['datasets']}
    need(all(v in datasets for v in models.values()), 'Unknown model table')
    need(all(links.get(x['dataset'] + '::' + x['member'], {}).get('labelOrigin') == 'model'
             for x in model['overrides']), 'Model overrides lost')
    types = dict(missing='—', unknownValue='preserve', timeZone='Asia/Shanghai', units=UNITS,
                 percentage=dict(one=100, percent=1), priority=['nullValues', 'enum', 'valueFormat', 'unitName'])
    charts = dict(status='suggestion', defaultView='table', autoAggregate=False,
                  trend=dict(mark='line', xRole='timestamp', yRole='measure', numericOnly=True,
                             requireSameUnit=True, labels='auto', tooltip='formatted'),
                  severity=dict(field='T_CURRENT_ALARM.SEVERITY', showLabel=True,
                                colors=[dict(value=i, color=color) for i, color in
                                        enumerate(['#cf1322', '#d46b08', '#ad6800', '#1677ff'], 1)]))
    counts = dict(datasets=len(datasets), fields=len(fields), relations=len(relations),
                  enumValues=sum(map(len, languages['zh-CN']['enums'].values())),
                  units=sum('unitName' in f for f in rules.values()),
                  formats=sum('valueFormat' in f for f in rules.values()),
                  modelDatasets=len(models), publicMembers=sum(len(d['members']) for d in model['datasets']),
                  bindings=len(links), preservedLabels=len(model['overrides']), englishDrafts=len(supplemental))
    manifest = dict(name='ic-presentation', schemaVersion=1, status='draft', locales=list(LOCALES),
                    counts=counts, sources=dict(metadata=origins, contract=source_signature(contract_path),
                                                publicModel=sha256(compact(model).encode()).hexdigest(),
                                                supplements={p.name: source_signature(p) for p in sorted(HERE.glob('*-en.json'))}))
    tables = dict(fields=visual, defaultPriority='normal', allowMetadataActions=False)
    review = dict(englishDrafts=supplemental, inactiveEvents=events, issues=dict(issues))
    docs = {'manifest.yaml': manifest, 'bindings.yaml': dict(datasets=models, members=links),
            'formats/types.yaml': types, 'formats/fields.yaml': rules, 'visuals/tables.yaml': tables,
            'visuals/charts.yaml': charts, 'review.yaml': review}
    docs.update({'i18n/' + loc + '.yaml': data for loc, data in languages.items()})
    files = {name: dump_yaml(data) for name, data in docs.items()}
    files['dari-labels.json'] = ('[\n  ' + ',\n  '.join(map(compact, labels)) + '\n]\n').encode()
    files['README.md'] = (HERE / 'README.md').read_bytes().replace(b'\r\n', b'\n')
    view = dict(languages=languages, rules=rules, visual=visual, datasets=datasets, relations=relations,
                links=links, labels=labels, supplemental=supplemental, issues=dict(issues), counts=counts,
                charts=charts, types=types)
    template = (HERE / 'preview.html').read_text('utf-8')
    html = template.replace('__FORMAT_JS__', (HERE / 'format.mjs').read_text('utf-8'))
    html = html.replace('__DATA__', compact(view).replace('<', '\\u003c'))
    archive = BytesIO()
    with ZipFile(archive, 'w') as package:
        for name, data in [('index.html', html.encode()), *files.items()]:
            item = ZipInfo('ic-presentation/' + name, date_time=(2026, 12, 13, 0, 0, 0))
            item.create_system = 3
            item.external_attr = 0o100644 << 16
            package.writestr(item, data, compress_type=ZIP_DEFLATED)
    outputs = {OUTPUT / name: data for name, data in files.items()}
    outputs[PREVIEW / 'index.html'] = html.encode()
    outputs[PREVIEW / 'ic-presentation.zip'] = archive.getvalue()
    print(compact(counts))
    return outputs


def runtime_format(field, defaults):
    # Only use conversions declared on the source column. An input ratio and
    # an already scaled percentage must never both be multiplied by 100.
    encoding = field.get('timeEncoding')
    fmt = field.get('valueFormat', {})
    if encoding in ('EpochMillis', 'Rfc3339Text') and field.get('timeSemantics') == 'Utc':
        result = dict(timeEncoding=encoding, timeZone=defaults['timeZone'])
        if fmt.get('nullValues') == [0]:
            result['zeroIsNull'] = True
        return result
    if field['storage'] not in ('double', 'float', 'integer', 'long') or fmt.get('type') == 'time':
        return
    unit = field.get('unitName')
    suffix = fmt.get('unit') or defaults['units'].get(unit)
    scale = 1
    if fmt.get('type') == 'percentage':
        need(unit == 'one', 'Missing ratio unit')
        suffix, scale = '%', defaults['percentage']['one']
    elif 'rate' in fmt:
        need(unit == 'bytes_per_second' and suffix == 'bps' and fmt['rate'] == 8, 'Invalid rate conversion')
        scale = fmt['rate']
    if not suffix and 'decimal' not in fmt:
        return
    result = dict(multiplier=scale)
    if suffix:
        result['suffix'] = suffix
    if 'decimal' in fmt:
        result['decimals'] = fmt['decimal']
    if fmt.get('roundingMode') == 'truncate':
        result['truncate'] = True
    return result


def compile_catalog(model_path, target):
    """Deploy from the curated YAML package. Never regenerate or overwrite it here."""
    need(target.name.endswith('.presentation.json'), 'Expected *.presentation.json')

    def document(name):
        return yaml.load((OUTPUT / name).read_bytes(), Loader=getattr(yaml, 'CSafeLoader', yaml.SafeLoader))

    defaults = document('formats/types.yaml')
    fields = document('formats/fields.yaml')
    languages = {locale: document('i18n/' + locale + '.yaml') for locale in LOCALES}
    need(all(lang['fields'].keys() == fields.keys() for lang in languages.values()), 'Missing translated fields')
    model_hash = sha256(model_path.read_bytes()).hexdigest()
    model = parse_json(subprocess.check_output(['node', HERE / 'model.mjs', model_path], cwd=ROOT))
    generation = read_json(MODEL / 'data/generation-contract.json')['model']
    issues = defaultdict(list)
    issues['enumCodeType'] = document('review.yaml')['issues'].get('enumCodeType', [])
    links, labels = model_labels(model, generation, languages, issues)
    need(links == document('bindings.yaml')['members'], 'Model bindings changed. Review the IC presentation package.')
    for label in labels:
        field = links[label['dataset'] + '::' + label['member']]['source']
        rule = runtime_format(fields[field], defaults)
        if rule:
            label['format'] = rule
    catalog = dict(schemaVersion=1, modelSha256=model_hash, labels=labels)
    target.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=target.parent) as tmp:
        candidate = Path(tmp) / 'ic-model.presentation.json'
        candidate.write_bytes((compact(catalog) + '\n').encode())
        # The same loader that DSH uses must accept this exact model and catalog.
        (Path(tmp) / 'ic-model.wasm').write_bytes(model_path.read_bytes())
        subprocess.run(['node', HERE / 'validate.mjs', Path(tmp) / 'ic-model.wasm'], cwd=ROOT, check=True)
        candidate.replace(target)
    print('IC presentation:', len(labels), 'members,', sum('format' in item for item in labels),
          'formats,', sum('values' in item for item in labels), 'enum dictionaries')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--model', type=Path, required=True)
    action = parser.add_mutually_exclusive_group()
    action.add_argument('--check', action='store_true')
    action.add_argument('--compile', type=Path, metavar='OUTPUT')
    args = parser.parse_args()
    if args.compile:
        compile_catalog(args.model.resolve(strict=True), args.compile.absolute())
        return
    outputs = generate(args.model.resolve(strict=True))
    for path, data in outputs.items():
        if args.check:
            need(path.is_file() and path.read_bytes() == data, f'Outdated output {path.relative_to(ROOT)}')
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
    print('Verified' if args.check else 'Generated', len(outputs), 'files')


if __name__ == '__main__':
    main()
