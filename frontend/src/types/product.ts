export interface Product {
  id: number;
  codigo: string;
  nombre: string;
  descripcion: string | null;
  categoria_id: number | null;
  precio_unitario: number;
  talla: string | null;
  stock_actual: number;
  stock_minimo: number;
  /** True for an active product whose stock is at or below its minimum, also without stock. */
  stock_bajo: boolean;
  activo: boolean;
  aplica_iva: boolean;
}

export interface Category {
  id: number;
  nombre: string;
}

export interface ProductCreate {
  nombre: string;
  descripcion?: string | null;
  categoria_id?: number | null;
  precio_unitario: number;
  talla?: string | null;
  stock_actual: number;
  stock_minimo: number;
  aplica_iva: boolean;
}

/** Only what changes, and what the person saw: the server rejects it if that is no longer true. */
export type ProductChange = Partial<Omit<Product, 'id'>> & { esperado: Partial<Omit<Product, 'id'>> };

export interface InventoryMovement {
  id: number;
  producto_id: number;
  tipo: 'entrada' | 'salida';
  cantidad: number;
  motivo: string;
  notas: string | null;
  fecha: string;
  usuario_id: number;
  usuario_nombre: string | null;
  stock_anterior: number;
  stock_resultante: number;
}

export interface InventorySummary {
  activos: number;
  stock_bajo: number;
  agotados: number;
  inactivos: number;
  /** Low stock and out of stock, the most critical first. */
  por_reponer: Product[];
  movimientos_recientes: (Pick<InventoryMovement, 'id' | 'tipo' | 'cantidad' | 'motivo' | 'fecha' | 'producto_id' | 'usuario_nombre'> & {
    producto_nombre: string;
    producto_talla: string | null;
  })[];
  /** Units of the last seven days in Ecuador. The last one is today. */
  dias: { fecha: string; entradas: number; salidas: number }[];
}

export interface InventoryEntryCreate {
  producto_id: number;
  cantidad: number;
  motivo: string;
  notas?: string | null;
}

export interface InventoryExitCreate {
  producto_id: number;
  cantidad: number;
  motivo: 'merma' | 'daño' | 'ajuste';
  notas?: string | null;
}
