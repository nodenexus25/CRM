import { MIGRATION_PRESETS, MIGRATION_SOURCES, IMPORT_FIELD_DEFINITIONS } from '@talentflow/types';

import { IMPORT_SKIP_FIELD, suggestMapping } from './import-fields';

describe('suggestMapping with migration presets', () => {
  it('maps a Bullhorn candidate export by its own header names', () => {
    const headers = ['First Name', 'Last Name', 'Mobile Phone', 'Current Company', 'Date Available', 'Owner'];
    expect(suggestMapping(headers, 'CANDIDATE', 'BULLHORN')).toEqual({
      'First Name': 'firstName',
      'Last Name': 'lastName',
      'Mobile Phone': 'phone',
      'Current Company': 'currentCompany',
      'Date Available': 'availabilityDate',
      Owner: IMPORT_SKIP_FIELD,
    });
  });

  it('matches JobDiva’s upper-case headers and falls back to the generic guess', () => {
    const mapping = suggestMapping(['FIRSTNAME', 'LASTNAME', 'CELLPHONE', 'email address'], 'CANDIDATE', 'JOBDIVA');
    expect(mapping).toMatchObject({ FIRSTNAME: 'firstName', LASTNAME: 'lastName', CELLPHONE: 'phone', 'email address': 'email' });
  });

  it('without a preset keeps the generic behaviour', () => {
    expect(suggestMapping(['Mobile Phone'], 'CANDIDATE')['Mobile Phone']).toBe(IMPORT_SKIP_FIELD);
    expect(suggestMapping(['Mobile Phone'], 'CANDIDATE', 'BULLHORN')['Mobile Phone']).toBe('phone');
  });

  it('only ever points at fields that exist on the entity', () => {
    for (const source of MIGRATION_SOURCES) {
      for (const [entity, columns] of Object.entries(MIGRATION_PRESETS[source].columns)) {
        const keys = new Set(IMPORT_FIELD_DEFINITIONS[entity as keyof typeof IMPORT_FIELD_DEFINITIONS].map((field) => field.key));
        for (const field of Object.values(columns ?? {})) {
          if (field !== IMPORT_SKIP_FIELD) expect([source, entity, keys.has(field) ? field : `missing:${field}`]).toEqual([source, entity, field]);
        }
      }
    }
  });
});
