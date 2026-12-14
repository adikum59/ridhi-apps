/* The entry for the one-page build (tools/build-test-html.mjs): puts the lab on window.LAB. */
import { makeLab } from './index.ts';
(globalThis as any).LAB = makeLab();
