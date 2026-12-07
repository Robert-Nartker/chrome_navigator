// Plain-language messages for errors from the AI providers.

/**
 * An AI provider saying the account has no credit left, in plain words and with what still works.
 * OpenAI's wording changed ("You have no credits remaining", not only the insufficient_quota code), and
 * Anthropic answers "Your credit balance is too low"; both came through as raw API errors.
 */
export function outOfCreditMessage(message: string): string | null {
  if (/credit balance is too low/i.test(message)) return outOfCredit("Anthropic", "console.anthropic.com");
  if (/no credits? remaining|insufficient_quota|exceeded your current quota/i.test(message)) return outOfCredit("OpenAI", "platform.openai.com");
  return null;
}

function outOfCredit(provider: string, site: string): string {
  return `Your ${provider} account is out of credit, so the AI can't answer. Built-in commands still work; add credit at ${site} to use the AI again.`;
}

