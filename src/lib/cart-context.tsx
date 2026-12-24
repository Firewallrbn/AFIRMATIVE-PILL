'use client';

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { useMutation, useQuery } from '@apollo/client/react';
import { CART, CREATE_CART } from '@/graphql/operations';
import type { Cart } from '@/lib/types';

/**
 * Estado del carrito en el cliente.
 *
 * Solo se guarda el ID en `localStorage`; el contenido real vive en el servidor y llega
 * por `useQuery`. Es una decisión de CQRS, no de comodidad: el carrito es un agregado
 * del write model y su fuente de verdad no puede ser el navegador. Si duplicáramos los
 * ítems en el cliente tendríamos dos verdades y ninguna confiable.
 */

const STORAGE_KEY = 'afirmative-pill:cart-id';

/**
 * Identificador del paciente para el entorno demo. En un sistema con autenticación
 * provendría de un JWT verificado en el contexto de GraphQL.
 */
export const PATIENT_ID = 'paciente-demo';

const storageListeners = new Set<() => void>();

function subscribeCartStorage(onStoreChange: () => void) {
  storageListeners.add(onStoreChange);
  window.addEventListener('storage', onStoreChange);
  return () => {
    storageListeners.delete(onStoreChange);
    window.removeEventListener('storage', onStoreChange);
  };
}

function getClientCartId(): string | null {
  return window.localStorage.getItem(STORAGE_KEY);
}

function getServerCartId(): string | null {
  return null;
}

function writeStoredCartId(next: string | null) {
  if (next === null) window.localStorage.removeItem(STORAGE_KEY);
  else window.localStorage.setItem(STORAGE_KEY, next);
  for (const listener of storageListeners) listener();
}

const subscribeHydration = () => () => {};
const getClientHydrated = () => true;
const getServerHydrated = () => false;

type CartContextValue = {
  cartId: string | null;
  cart: Cart | null;
  itemCount: number;
  loading: boolean;
  /** Devuelve el carrito abierto; si no hay, ejecuta el comando `createCart`. */
  ensureCart: () => Promise<string>;
  /** Olvida el carrito local (tras emitir el pedido, o si quedó cerrado). */
  resetCart: () => void;
  refetchCart: () => void;
};

const CartContext = createContext<CartContextValue | null>(null);

export function CartProvider({ children }: { children: ReactNode }) {
  const hydrated = useSyncExternalStore(
    subscribeHydration,
    getClientHydrated,
    getServerHydrated,
  );
  const storedCartId = useSyncExternalStore(
    subscribeCartStorage,
    getClientCartId,
    getServerCartId,
  );

  const { data, loading, refetch } = useQuery<{ cart: Cart | null }>(CART, {
    variables: { id: storedCartId },
    skip: !storedCartId,
  });

  const [createCart] = useMutation(CREATE_CART);

  const isClosedCart = Boolean(data?.cart && data.cart.status !== 'OPEN');
  const activeCartId = isClosedCart ? null : storedCartId;
  const activeCart = isClosedCart ? null : (data?.cart ?? null);

  // Un carrito ya facturado no sirve para seguir comprando: se limpia de localStorage
  // para que el próximo "agregar" cree uno nuevo.
  useEffect(() => {
    if (isClosedCart) {
      writeStoredCartId(null);
    }
  }, [isClosedCart]);

  const ensureCart = useCallback(async () => {
    if (activeCartId) return activeCartId;
    const result = await createCart({ variables: { patientId: PATIENT_ID } });
    const created = (result.data as { createCart?: { cart?: { id: string } } } | undefined)
      ?.createCart?.cart?.id;
    if (!created) throw new Error('No se pudo abrir el carrito.');
    writeStoredCartId(created);
    return created;
  }, [activeCartId, createCart]);

  const resetCart = useCallback(() => {
    writeStoredCartId(null);
  }, []);

  const value = useMemo<CartContextValue>(
    () => ({
      cartId: activeCartId,
      cart: activeCart,
      itemCount: activeCart?.items.reduce((total, item) => total + item.quantity, 0) ?? 0,
      loading: !hydrated || loading,
      ensureCart,
      resetCart,
      refetchCart: () => {
        void refetch();
      },
    }),
    [activeCartId, activeCart, hydrated, loading, ensureCart, resetCart, refetch],
  );

  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart(): CartContextValue {
  const context = useContext(CartContext);
  if (!context) throw new Error('useCart debe usarse dentro de <CartProvider>.');
  return context;
}
