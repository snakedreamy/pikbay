// Synchronous model registry for direct inference. The workbench lazy-loads each domain separately.
import art from './weights-art';
import photo from './weights-photo';

export const weights = { art, photo } as const;
