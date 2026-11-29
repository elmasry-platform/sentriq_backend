import { FormsService } from './forms.service';
import { PostgrestService } from '../supabase/postgrest.service';

/** POST /v1/forms/validate answers { valid, errors }: valid = the DB list is empty (mocked only: no real database). */
const U = '11111111-1111-4111-8111-111111111111';
const svcWith = (answer: unknown) => new FormsService({ rpc: jest.fn().mockResolvedValue(answer), select: jest.fn() } as unknown as PostgrestService);
const emptyForm = { tenantId: U, title: { en: 'x' }, definition: { sections: [{ id: 's1', title: { en: 'S' }, questionIds: [] }], questions: [] } } as never;

describe('forms validate result (mocked only)', () => {
  it('empty form: the DB list [no_answerable_question] is returned untouched and valid is false', async () => {
    expect(await svcWith([{ code: 'no_answerable_question' }]).validate('t', emptyForm)).toEqual({ valid: false, errors: [{ code: 'no_answerable_question' }] });
  });
  it('empty list: valid is true', async () => {
    expect(await svcWith([]).validate('t', emptyForm)).toEqual({ valid: true, errors: [] });
  });
  it('a null DB answer is treated as an empty list (valid:true)', async () => {
    expect(await svcWith(null).validate('t', emptyForm)).toEqual({ valid: true, errors: [] });
  });
});
