import { describe, expect, it, vi } from 'vitest';
import * as dbModule from '@/server/shared/db';
import { approveOrder, cancelOrder, dispatchOrder } from './order-lifecycle';

function createMockSql(rowsByCall: unknown[][]) {
  const executedSql: string[] = [];
  let callIndex = 0;

  const tx = (strings: TemplateStringsArray) => {
    executedSql.push(strings.join('?').replace(/\s+/g, ' ').trim());
    return Promise.resolve(rowsByCall[callIndex++] ?? []);
  };

  const mockSql = {
    json: (value: unknown) => value,
    begin: async <T>(cb: (txClient: typeof tx) => Promise<T>) => cb(tx),
  };

  return { mockSql, executedSql };
}

describe('order-lifecycle handlers (transaccional con FOR UPDATE)', () => {
  it('bloquea la fila con FOR UPDATE antes de aprobar y emite OrderApproved', async () => {
    const { mockSql, executedSql } = createMockSql([
      [{ id: '10', status: 'PENDING_APPROVAL', patient_id: 'paciente-demo' }],
      [],
      [],
      [],
    ]);
    const spy = vi.spyOn(dbModule, 'db').mockReturnValue(mockSql as unknown as dbModule.Sql);

    try {
      const result = await approveOrder('10');
      expect(result).toEqual({ orderId: '10', errors: [] });
      expect(executedSql[0].toLowerCase()).toContain('for update');
      expect(executedSql.some((q) => q.includes("status = 'APPROVED'"))).toBe(true);
      expect(executedSql.some((q) => q.includes("'OrderApproved'"))).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it('rechaza transiciones ilegales dentro de la transacción sin escribir cambios', async () => {
    const { mockSql, executedSql } = createMockSql([
      [{ id: '10', status: 'PENDING_APPROVAL', patient_id: 'paciente-demo' }],
    ]);
    const spy = vi.spyOn(dbModule, 'db').mockReturnValue(mockSql as unknown as dbModule.Sql);

    try {
      const result = await dispatchOrder('10');
      expect(result.orderId).toBeNull();
      expect(result.errors[0]?.code).toBe('INVALID_STATE');
      expect(executedSql).toHaveLength(1);
      expect(executedSql[0].toLowerCase()).toContain('for update');
    } finally {
      spy.mockRestore();
    }
  });

  it('al cancelar bloquea orden y reservas en orden ascendente y devuelve stock', async () => {
    const { mockSql, executedSql } = createMockSql([
      [{ id: '10', status: 'APPROVED', patient_id: 'paciente-demo' }],
      [{ medication_id: '1', quantity: 2 }],
      [],
      [],
      [],
      [],
    ]);
    const spy = vi.spyOn(dbModule, 'db').mockReturnValue(mockSql as unknown as dbModule.Sql);

    try {
      const result = await cancelOrder('10', 'Solicitud del paciente');
      expect(result).toEqual({ orderId: '10', errors: [] });
      expect(executedSql[0].toLowerCase()).toContain('for update');
      expect(executedSql[1].toLowerCase()).toContain('order by medication_id asc for update');
      expect(executedSql.some((q) => q.includes('stock = stock +'))).toBe(true);
      expect(executedSql.some((q) => q.includes("'OrderCancelled'"))).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });
});
