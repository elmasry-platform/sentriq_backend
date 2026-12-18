import { formDto, sectionsForJourney } from './forms.service';

/**
 * The builder crashed on staging with "Cannot read properties of undefined (reading 'map')" because a section arrived
 * with questionIds but no questions. These pin the shape the clients read.
 */
describe('formDto sections', () => {
  const definition = {
    sections: [
      { id: 'section_1', title: { en: 'PPE issue', ar: 'صرف معدات الوقاية' }, description: { en: '', ar: '' }, questionIds: ['question_1', 'question_missing'] },
    ],
    questions: [
      {
        id: 'question_1',
        title: { en: 'All required PPE issued', ar: 'تم صرف كل معدات الوقاية' },
        help: { en: 'Check the sheet', ar: '' },
        type: 'boolean',
        required: true,
        config: { findingOn: true, findingSeverity: 'high', yesLabel: { en: 'Yes', ar: 'نعم' } },
        scoring: { weight: 2 },
        sectionId: 'section_1',
      },
    ],
  };

  it('lifts each question into its section, in the order the section names them', () => {
    const sections = sectionsForJourney(definition) as Array<Record<string, unknown>>;
    expect(sections).toHaveLength(1);
    expect(sections[0].titleEn).toBe('PPE issue');
    expect(sections[0].titleAr).toBe('صرف معدات الوقاية');
    expect(sections[0].questionIds).toEqual(['question_1', 'question_missing']);
    const questions = sections[0].questions as Array<Record<string, unknown>>;
    expect(questions).toHaveLength(1);
    expect(questions[0]).toMatchObject({
      id: 'question_1',
      promptEn: 'All required PPE issued',
      promptAr: 'تم صرف كل معدات الوقاية',
      helpEn: 'Check the sheet',
      fieldType: 'yes_no',
      required: true,
      autoFlagOnUnsafe: true,
      defaultFindingSeverity: 'high',
      scoringWeight: 2,
    });
  });

  it('answers an empty list rather than undefined when the definition holds no sections', () => {
    expect(sectionsForJourney({})).toEqual([]);
    expect(sectionsForJourney({ sections: 'not an array' })).toEqual([]);
    const row = { id: 'f1', title: { en: 'T', ar: 'ت' }, revision: 1, status: 'draft', definition: {} };
    expect(formDto(row).sections).toEqual([]);
  });
});

describe('formDto select choices', () => {
  const section = (config: Record<string, unknown>) => ({
    sections: [{ id: 's1', title: { en: 'S', ar: 'س' }, description: { en: '', ar: '' }, questionIds: ['q1'] }],
    questions: [
      { id: 'q1', title: { en: 'Pick', ar: 'اختر' }, help: { en: '', ar: '' }, type: 'multi_select', required: true, config, sectionId: 's1' },
    ],
  });

  it('lifts the stored choices into options and optionsAr, in both languages', () => {
    // The builder writes config.choices; the mapper used to read only config.options, so a saved select came
    // back with no answers at all and the next save replaced them with the defaults.
    const questions = (sectionsForJourney(section({
      choices: [
        { id: 'choice_1', label: { en: '1111', ar: 'ألف' } },
        { id: 'choice_2', label: { en: '5555', ar: 'خمسة' } },
      ],
    })) as Array<Record<string, unknown>>)[0].questions as Array<Record<string, unknown>>;
    expect(questions[0].options).toEqual(['1111', '5555']);
    expect(questions[0].optionsAr).toEqual(['ألف', 'خمسة']);
    expect(questions[0].fieldType).toBe('multi_select');
  });

  it('prefers the flat options when the definition still carries them', () => {
    const questions = (sectionsForJourney(section({
      options: ['A', 'B'],
      optionsAr: ['أ', 'ب'],
      choices: [{ id: 'choice_1', label: { en: 'ignored', ar: 'متجاهل' } }],
    })) as Array<Record<string, unknown>>)[0].questions as Array<Record<string, unknown>>;
    expect(questions[0].options).toEqual(['A', 'B']);
    expect(questions[0].optionsAr).toEqual(['أ', 'ب']);
  });

  it('answers null options for a question that has none', () => {
    const questions = (sectionsForJourney(section({})) as Array<Record<string, unknown>>)[0].questions as Array<Record<string, unknown>>;
    expect(questions[0].options).toBeNull();
    expect(questions[0].optionsAr).toBeNull();
  });
});
