// The one Trusted Types policy: it can only vouch for same-origin script URLs.
interface Factory { createPolicy(name: string, rules: { createScriptURL(u: string): string }): { createScriptURL(u: string): string } }

const rules = {
  createScriptURL(u: string) {
    if (new URL(u, location.href).origin !== location.origin) throw new TypeError('blocked script URL');
    return u;
  }
};
const factory = (globalThis as { trustedTypes?: Factory }).trustedTypes;
const policy = factory ? factory.createPolicy('mm', rules) : rules;

export const scriptUrl = (u: string) => policy.createScriptURL(u) as unknown as string;
