import { describe, expect, it, vi } from 'vitest';
import { createLoaders } from './index';
import {
  cartWriteRepository,
  type CartItemWithCartRow,
} from '@/server/command-side/write-repositories/cart-write-repository';

describe('cartItemsByCartId DataLoader', () => {
  it('agrupa múltiples lecturas del mismo carrito en una sola consulta SQL', async () => {
    const rows: CartItemWithCartRow[] = [
      {
        cart_id: '7',
        medication_id: '1',
        quantity: 2,
        name: 'Acetaminofén Forte',
        sku: 'MED-001',
        dosage: '500 mg',
        presentation: 'Caja x 20',
        price: '9500',
        stock: 100,
        requires_prescription: false,
      },
    ];

    const spy = vi
      .spyOn(cartWriteRepository, 'findItemsByCartIds')
      .mockResolvedValue(rows);

    try {
      const loaders = createLoaders();

      // Simula Cart.items, Cart.subtotal y Cart.requiresPrescription en el mismo tick
      const [forItems, forSubtotal, forRx] = await Promise.all([
        loaders.cartItemsByCartId.load('7'),
        loaders.cartItemsByCartId.load('7'),
        loaders.cartItemsByCartId.load('7'),
      ]);

      expect(spy).toHaveBeenCalledTimes(1);
      expect(spy).toHaveBeenCalledWith(['7']);
      expect(forItems).toHaveLength(1);
      expect(forSubtotal).toEqual(forItems);
      expect(forRx).toEqual(forItems);
    } finally {
      spy.mockRestore();
    }
  });

  it('invalida la caché del carrito cuando se llama clear() tras una mutación', async () => {
    const spy = vi
      .spyOn(cartWriteRepository, 'findItemsByCartIds')
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        {
          cart_id: '7',
          medication_id: '3',
          quantity: 1,
          name: 'Amoxicilina Clavulanato',
          sku: 'MED-003',
          dosage: '875 mg',
          presentation: 'Caja x 14',
          price: '46000',
          stock: 40,
          requires_prescription: true,
        },
      ]);

    try {
      const loaders = createLoaders();
      expect(await loaders.cartItemsByCartId.load('7')).toEqual([]);

      loaders.cartItemsByCartId.clear('7');
      const updated = await loaders.cartItemsByCartId.load('7');

      expect(spy).toHaveBeenCalledTimes(2);
      expect(updated).toHaveLength(1);
      expect(updated[0].medication_id).toBe('3');
    } finally {
      spy.mockRestore();
    }
  });
});
