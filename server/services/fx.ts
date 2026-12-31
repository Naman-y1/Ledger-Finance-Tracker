import crypto from 'node:crypto';
import type { DB } from '../db/database.js';
import type { FxRateSnapshot, SupportedCurrency } from '../../shared/types.js';
import {
  DEFAULT_RATES_TO_NPR_MICROS,
  FX_MICROS_SCALE,
  convertMinorWithRateMicros,
} from '../../shared/money.js';

export async function listFxRates(db: DB, userId: string): Promise<FxRateSnapshot[]> {
  const rows = await db.query<{
    id: string;
    from_currency: string;
    to_currency: string;
    rate_micros: number;
    effective_date: string;
    created_at: string;
  }>(
    `SELECT id, from_currency, to_currency, rate_micros, effective_date, created_at
     FROM fx_rates
     WHERE user_id = ?
     ORDER BY effective_date DESC, from_currency ASC, to_currency ASC`,
    [userId]
  );

  return rows.map((r) => ({
    ...r,
    rate_micros: Number(r.rate_micros),
  }));
}

export async function upsertFxRate(
  db: DB,
  userId: string,
  params: {
    from_currency: string;
    to_currency: string;
    rate_micros: number;
    effective_date: string;
  }
): Promise<FxRateSnapshot> {
  const fromCur = params.from_currency.toUpperCase();
  const toCur = params.to_currency.toUpperCase();
  if (fromCur === toCur) {
    throw new Error('Source and target currencies must be different');
  }

  const nowIso = new Date().toISOString();
  const id = crypto.randomUUID();

  await db.execute(
    `INSERT INTO fx_rates (id, user_id, from_currency, to_currency, rate_micros, effective_date, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE
       rate_micros = VALUES(rate_micros)`,
    [id, userId, fromCur, toCur, params.rate_micros, params.effective_date, nowIso]
  );

  const saved = await db.queryOne<{
    id: string;
    from_currency: string;
    to_currency: string;
    rate_micros: number;
    effective_date: string;
    created_at: string;
  }>(
    `SELECT id, from_currency, to_currency, rate_micros, effective_date, created_at
     FROM fx_rates
     WHERE user_id = ? AND from_currency = ? AND to_currency = ? AND effective_date = ?`,
    [userId, fromCur, toCur, params.effective_date]
  );

  return {
    ...saved!,
    rate_micros: Number(saved!.rate_micros),
  };
}

export async function deleteFxRate(db: DB, userId: string, id: string): Promise<boolean> {
  const res = await db.execute('DELETE FROM fx_rates WHERE id = ? AND user_id = ?', [id, userId]);
  return res.affectedRows > 0;
}

function getDefaultPairRateMicros(fromCur: string, toCur: string): number {
  const fromNpr =
    DEFAULT_RATES_TO_NPR_MICROS[fromCur as SupportedCurrency] ?? FX_MICROS_SCALE;
  const toNpr =
    DEFAULT_RATES_TO_NPR_MICROS[toCur as SupportedCurrency] ?? FX_MICROS_SCALE;
  const scale = BigInt(FX_MICROS_SCALE);
  return Number((BigInt(fromNpr) * scale + BigInt(toNpr) / 2n) / BigInt(toNpr));
}

export interface FxRateLookup {
  convert(amountMinor: number, fromCurrency: string, toCurrency: string, asOfDate: string): number;
  getRateMicros(fromCurrency: string, toCurrency: string, asOfDate: string): number;
}

/**
 * Loads all dated FX snapshots for `userId` once and exposes fast pure-integer
 * point-in-time conversion without mutating historical account entries.
 */
export async function buildFxLookup(db: DB, userId: string): Promise<FxRateLookup> {
  const snapshots = await listFxRates(db, userId);

  const getRateMicros = (fromCurrency: string, toCurrency: string, asOfDate: string): number => {
    const fromCur = fromCurrency.toUpperCase();
    const toCur = toCurrency.toUpperCase();
    if (fromCur === toCur) return FX_MICROS_SCALE;

    // Direct pair: latest effective_date <= asOfDate (snapshots are sorted effective_date DESC)
    const direct = snapshots.find(
      (s) => s.from_currency === fromCur && s.to_currency === toCur && s.effective_date <= asOfDate
    );
    if (direct) return direct.rate_micros;

    // Inverse pair
    const inverse = snapshots.find(
      (s) => s.from_currency === toCur && s.to_currency === fromCur && s.effective_date <= asOfDate
    );
    if (inverse && inverse.rate_micros > 0) {
      const scaleSq = BigInt(FX_MICROS_SCALE) * BigInt(FX_MICROS_SCALE);
      return Number((scaleSq + BigInt(inverse.rate_micros) / 2n) / BigInt(inverse.rate_micros));
    }

    // Fallback: latest snapshot for pair regardless of date (if user entered a future/today rate)
    const anyDirect = snapshots.find((s) => s.from_currency === fromCur && s.to_currency === toCur);
    if (anyDirect) return anyDirect.rate_micros;
    const anyInverse = snapshots.find((s) => s.from_currency === toCur && s.to_currency === fromCur);
    if (anyInverse && anyInverse.rate_micros > 0) {
      const scaleSq = BigInt(FX_MICROS_SCALE) * BigInt(FX_MICROS_SCALE);
      return Number(
        (scaleSq + BigInt(anyInverse.rate_micros) / 2n) / BigInt(anyInverse.rate_micros)
      );
    }

    return getDefaultPairRateMicros(fromCur, toCur);
  };

  return {
    getRateMicros,
    convert(amountMinor: number, fromCurrency: string, toCurrency: string, asOfDate: string): number {
      const rate = getRateMicros(fromCurrency, toCurrency, asOfDate);
      return convertMinorWithRateMicros(amountMinor, rate);
    },
  };
}
