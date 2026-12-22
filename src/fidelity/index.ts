/** The fidelity table (docs/fidelity.json, docs/FIDELITY.md), typed. */
import data from '../../docs/fidelity.json';
import type { FidelityTable } from './table';

export * from './table';
export const FIDELITY = data as unknown as FidelityTable;
