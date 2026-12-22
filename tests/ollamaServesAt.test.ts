import { expect, it } from 'vitest';
import { ollamaServesAt } from '../electron/ollama';

it('starts Ollama only for an address it would answer at', () => {
  expect(ollamaServesAt('http://127.0.0.1:11434')).toBe(true);
  expect(ollamaServesAt('')).toBe(true);
  // The benchmark's proxy: a second Ollama would come up beside it, without the user's models.
  expect(ollamaServesAt('http://127.0.0.1:53817')).toBe(false);
  expect(ollamaServesAt('http://localhost:12000', '0.0.0.0:12000')).toBe(true);
  expect(ollamaServesAt('http://localhost:11434', 'http://127.0.0.1:12000/')).toBe(false);
  expect(ollamaServesAt('http://localhost:11434', '0.0.0.0')).toBe(true);
});
