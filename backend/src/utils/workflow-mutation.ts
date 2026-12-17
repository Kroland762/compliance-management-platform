import { Request, Response } from 'express';
import { Transaction } from 'sequelize';
import { asyncHandler } from './http';
import { fileStorage } from '../services/file-storage.service';
import idem from '../services/idempotency.service';

export function mutation(
  name: string,
  run: (req: Request, tx: Transaction, files: string[]) => Promise<Record<string, unknown>>
) {
  return asyncHandler(async (req: Request, res: Response) => {
    const staged: string[] = [];
    let result;
    try {
      result = await idem.execute(
        name,
        idem.requireKey(req.header('Idempotency-Key')),
        req.user!.userId,
        { params: req.params, body: req.body, version: req.header('If-Match') },
        (tx) => run(req, tx, staged)
      );
    } catch (e) {
      await Promise.allSettled(staged.map((key) => fileStorage.delete(key)));
      throw e;
    }
    res.json({ success: true, data: result.value });
  });
}
