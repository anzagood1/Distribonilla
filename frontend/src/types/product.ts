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

export interface ProductCreate {
  nombre: string;
  descripcion?: string | null;
  precio_unitario: number;
  talla?: string | null;
  stock_actual: number;
  stock_minimo: number;
  aplica_iva: boolean;
}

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
