import { describe, expect, it } from 'vitest';
import { parseFaqForSave } from './faq-config.js';

describe('parseFaqForSave', () => {
  it('accepts a valid FAQ section payload', () => {
    const res = parseFaqForSave({
      heroTitle: 'FAQ.',
      intro: 'Common questions about Slimza.',
      eyebrow: 'Help centre',
      heading: 'Frequently Asked Questions',
      showContactBox: true,
      contactTitle: 'Still have questions?',
      contactText: 'Message our support team.',
      contactButtonText: 'Contact us',
      contactButtonHref: '/contact',
      supportEmail: 'info@slimza.com',
      items: [
        {
          id: 'faq-1',
          question: 'What is Slimza?',
          answer: 'Slimza offers natural wellness products.',
          category: 'General',
          active: true,
          archivedAt: null,
        },
      ],
    });

    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.data.items).toHaveLength(1);
      expect(res.data.items[0].category).toBe('General');
    }
  });

  it('rejects empty questions or duplicate item ids', () => {
    const emptyQuestion = parseFaqForSave({
      items: [{ id: 'faq-1', question: '   ', answer: 'Answer', active: true }],
    });
    expect(emptyQuestion.ok).toBe(false);

    const dupIds = parseFaqForSave({
      items: [
        { id: 'faq-1', question: 'Q1', answer: 'A1' },
        { id: 'faq-1', question: 'Q2', answer: 'A2' },
      ],
    });
    expect(dupIds.ok).toBe(false);
  });
});
