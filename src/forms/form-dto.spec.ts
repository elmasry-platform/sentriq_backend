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
