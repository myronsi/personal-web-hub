import { z } from 'zod';

export const DATA_CLASSES = ['ordinary', 'personal', 'finance', 'health'] as const;

export const DataClassSchema = z.enum(DATA_CLASSES).meta({ id: 'DataClass' });

export type DataClass = z.infer<typeof DataClassSchema>;
