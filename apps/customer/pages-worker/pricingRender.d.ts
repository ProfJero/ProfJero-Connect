/* Types for pricingRender.js (imported by vite.config.ts at build time). */
export function pjEsc(v: unknown): string;
export function pjMoney(n: number): string;
export function pjRate(n: number): string;
export function pjUnits(n: number): string;
export function pjRenderSms(pricing: unknown): string;
export function pjRenderData(catalog: unknown): string;
export function pjRenderSummary(sms: unknown, catalog: unknown): string;
export const PRICING_RENDER_FUNCTIONS: Array<(...args: never[]) => unknown>;
