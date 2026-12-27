import { fileURLToPath } from 'node:url';
import { model } from '@coderline/alphatab';
import Ajv, { type ValidateFunction } from 'ajv';
import { createGenerator } from 'ts-json-schema-generator';
import type { JSONSchema7 } from 'json-schema';
import type { EditCommand } from '../edit-types';
import { standardPercussionCatalog } from '../editor/percussion-catalog';

// Generate only on demand. A client sees just the requested command's reachable types.
function makeCatalog() {
  const root = createGenerator({
    path: fileURLToPath(new URL('../edit-types.ts', import.meta.url)).replaceAll('\\', '/'),
    type: 'EditCommand', skipTypeCheck: true, additionalProperties: false,
  }).createSchema('EditCommand') as JSONSchema7;
  const commands = new Map<string, JSONSchema7>();
  const resolve = (ref: string) => root.definitions![decodeURIComponent(ref.split('/').pop()!)] as JSONSchema7;
  function collect(schema: JSONSchema7) {
    if (schema.$ref) return collect(resolve(schema.$ref));
    if (schema.anyOf) {
      for (const member of schema.anyOf) collect(member as JSONSchema7);
      return;
    }
    const name = (schema.properties?.type as JSONSchema7)?.const;
    if (typeof name !== 'string') throw new Error('Missing editor command discriminator.');
    commands.set(name, schema);
  }
  collect(root);
  function describe(type: string) {
    const command = commands.get(type);
    if (!command) throw new Error('Unknown editor command. Call describe_commands without a type to list names.');
    const definitions: Record<string, JSONSchema7> = {};
    function visit(node: unknown) {
      if (!node || typeof node !== 'object') return;
      if ('$ref' in node && typeof node.$ref === 'string') {
        const key = decodeURIComponent(node.$ref.split('/').pop()!);
        if (!Object.hasOwn(definitions, key)) {
          definitions[key] = resolve(node.$ref);
          visit(definitions[key]);
        }
      }
      Object.values(node).forEach(visit);
    }
    visit(command);
    return { ...command, definitions };
  }
  return { commands: [...commands.keys()].sort(), describe };
}

// Native files use alphaTab's numeric notation codes. Give clients their musical names too.
function notationValues(type: string) {
  const enums: Record<string, object> = {};
  switch (type) {
    case 'addPercussionNote': case 'setPercussionNote': case 'remapPercussion':
      return { guidance: 'For existing drum tracks use inspect_tab with section percussion. Imported scores can have different articulation IDs.',
        articulations: standardPercussionCatalog.map(({ id, label, outputMidiNumber }) => ({ id, label, outputMidiNumber })) };
    case 'setNoteTechniques': case 'setNoteTechniquesByIndex':
      Object.assign(enums, { accent: model.AccentuationType, dynamics: model.DynamicValue, fingers: model.Fingers,
        slideIn: model.SlideInType, slideOut: model.SlideOutType, vibrato: model.VibratoType, ornament: model.NoteOrnament,
        bendType: model.BendType, bendStyle: model.BendStyle, harmonicType: model.HarmonicType, trillSpeed: model.Duration });
      break;
    case 'setBeatTechniques':
      Object.assign(enums, { pickStroke: model.PickStroke, brushType: model.BrushType, tremoloStyle: model.TremoloPickingStyle,
        whammyType: model.WhammyType, whammyStyle: model.BendStyle });
      break;
    case 'setBeatGestures':
      Object.assign(enums, { golpe: model.GolpeType, rasgueado: model.Rasgueado, fade: model.FadeType, vibrato: model.VibratoType,
        barreShape: model.BarreShape, beamingMode: model.BeatBeamingMode, wahPedal: model.WahPedal });
      break;
    case 'setBarNotation': case 'addPitchedTrack': case 'addStaff': case 'setStaffSettings':
      Object.assign(enums, { clef: model.Clef, keySignature: model.KeySignature, keyMode: model.KeySignatureType });
      break;
    case 'setBeatRhythm': case 'insertBeat': case 'setDuration': enums.duration = model.Duration; enums.graceType = model.GraceType; break;
    case 'setBarGestures': case 'setOttava': enums.ottava = model.Ottavia; break;
    case 'setCrescendo': enums.crescendo = model.CrescendoType; enums.targetDynamics = model.DynamicValue; break;
    case 'setMasterBarGestures': enums.tripletFeel = model.TripletFeel; break;
    case 'setFermata': enums.fermataType = model.FermataType; break;
    case 'setDirections': enums.directions = model.Direction; break;
    case 'setNoteSpelling': enums.accidentalMode = model.NoteAccidentalMode; break;
    default: return {};
  }
  return { codes: Object.fromEntries(Object.entries(enums).map(([field, entries]) =>
    [field, Object.fromEntries(Object.entries(entries).filter(([, value]) => typeof value === 'number'))])) };
}

let catalog: ReturnType<typeof makeCatalog>;
const ajv = new Ajv({ strict: false, ownProperties: true });
const validators = new Map<string, ValidateFunction>();
export function describeCommands(type?: string) {
  catalog ??= makeCatalog();
  const coordinates = 'Native commands use zero-based track, staff, bar, voice, beat and noteIndex. String 1 is low. Native tuning arrays run high to low. Use inspect_tab for track IDs and settings.';
  return type ? { coordinates, schema: catalog.describe(type), ...notationValues(type) } : { coordinates, commands: catalog.commands };
}

export function validateCommands(input: { type: string }[]): EditCommand[] {
  catalog ??= makeCatalog();
  for (const [i, command] of input.entries()) {
    const type = command.type;
    const validate = validators.get(type) ?? ajv.compile(catalog.describe(type));
    validators.set(type, validate);
    if (!validate(command)) throw new Error(`Command ${i + 1} (${type}): ${ajv.errorsText(validate.errors)}`);
  }
  return input as EditCommand[];
}
