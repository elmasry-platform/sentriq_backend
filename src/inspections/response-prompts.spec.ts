import { definitionQuestions, fillResponsePrompts, needsQuestionText } from './response-prompts';

// The library shape the builder saves: a top-level questions array, text under title.en, sections joined by sectionId.
const LIBRARY = {
  sections: [{ id: 's1', title: { en: 'Guarding', ar: 'الواقيات' }, questionIds: ['q1'] }],
  questions: [
    { id: 'q1', code: 'Q-1', title: { en: 'Are guards fitted?', ar: 'هل الواقيات مثبتة؟' }, sectionId: 's1' },
    { id: 'q2', code: 'Q-2', title: { en: 'Is the log signed?', ar: 'هل السجل موقّع؟' } },
  ],
};

// The journey shape: questions nested in sections, the prompt spelled promptEn/promptAr.
const JOURNEY = {
  sections: [
    {
      id: 'sec-1',
      titleEn: 'Controls',
      titleAr: 'أجهزة التحكم',
      questions: [{ id: 'j1', code: 'J-1', promptEn: 'Do brakes hold?', promptAr: 'هل تعمل المكابح؟' }],
    },
  ],
};

const stored = (over: Record<string, unknown> = {}) => ({
  questionId: 'q1',
  questionCode: 'Q-1',
  promptEn: null,
  promptAr: null,
  sectionTitleEn: '',
  sectionTitleAr: '',
  value: 'yes',
  flagged: false,
  ...over,
});

describe('response prompts', () => {
  it('reads the library shape, joining each question to its section', () => {
    const questions = definitionQuestions(LIBRARY);
    expect(questions.get('q1')).toEqual({ promptEn: 'Are guards fitted?', promptAr: 'هل الواقيات مثبتة؟', sectionEn: 'Guarding', sectionAr: 'الواقيات', code: 'Q-1' });
    expect(questions.get('q2')?.sectionEn).toBe('');
  });

  it('reads the journey shape', () => {
    const questions = definitionQuestions(JOURNEY);
    expect(questions.get('j1')).toMatchObject({ promptEn: 'Do brakes hold?', promptAr: 'هل تعمل المكابح؟', sectionEn: 'Controls', sectionAr: 'أجهزة التحكم' });
  });

  it('fills a response that was seeded with no question, and keeps its answer', () => {
    const filled = fillResponsePrompts([stored()], LIBRARY) as Array<Record<string, unknown>>;
    expect(filled[0]).toMatchObject({
      questionId: 'q1',
      promptEn: 'Are guards fitted?',
      promptAr: 'هل الواقيات مثبتة؟',
      sectionTitleEn: 'Guarding',
      sectionTitleAr: 'الواقيات',
      value: 'yes',
    });
  });

  it('never replaces a stored prompt', () => {
    const filled = fillResponsePrompts([stored({ promptEn: 'Stored English', promptAr: 'محفوظ' })], LIBRARY) as Array<Record<string, unknown>>;
    expect(filled[0].promptEn).toBe('Stored English');
    expect(filled[0].promptAr).toBe('محفوظ');
    // The section was still empty in the stored row, so it is filled.
    expect(filled[0].sectionTitleEn).toBe('Guarding');
  });

  it('matches on the code when the id is gone, and leaves an unknown question alone', () => {
    const byCode = fillResponsePrompts([stored({ questionId: 'gone' })], LIBRARY) as Array<Record<string, unknown>>;
    expect(byCode[0].promptEn).toBe('Are guards fitted?');
    const unknown = { questionId: 'nope', questionCode: 'NOPE', promptEn: null, value: 'no' };
    expect(fillResponsePrompts([unknown], LIBRARY)).toEqual([unknown]);
  });

  it('leaves everything as it was when the definition is missing or unreadable', () => {
    const rows = [stored()];
    expect(fillResponsePrompts(rows, null)).toEqual(rows);
    expect(fillResponsePrompts(rows, {})).toEqual(rows);
    expect(fillResponsePrompts('not an array', LIBRARY)).toBe('not an array');
  });

  it('says whether a fill is needed at all', () => {
    expect(needsQuestionText([stored()])).toBe(true);
    expect(needsQuestionText([stored({ promptEn: 'a', promptAr: 'ب' })])).toBe(false);
    expect(needsQuestionText([])).toBe(false);
    expect(needsQuestionText(null)).toBe(false);
  });

  it('reads a published version that wraps the definition', () => {
    const wrapped = { title: { en: 'QA contract probe' }, category: 'inspection', languages: ['en'], definition: LIBRARY };
    const questions = definitionQuestions(wrapped);
    expect(questions.get('q1')).toMatchObject({ promptEn: 'Are guards fitted?', sectionEn: 'Guarding' });
    const filled = fillResponsePrompts([stored()], wrapped) as Array<Record<string, unknown>>;
    expect(filled[0].promptEn).toBe('Are guards fitted?');
  });
});
