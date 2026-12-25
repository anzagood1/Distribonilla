import { useState } from 'react';
import { isAxiosError } from 'axios';
import { Link, useNavigate } from 'react-router-dom';
import { inventoryServiceUnavailable } from '../auth/useAuthorizedInventoryRead';
import ProductForm from '../components/ProductForm';
import { usePage } from '../hooks/usePage';
import { createProduct } from '../services/productService';
import type { ProductCreate } from '../types/product';

function CreateProduct() {
  const navigate = useNavigate();
  const heading = usePage('Nuevo producto');

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleCreateProduct = async (product: ProductCreate) => {
    try {
      setLoading(true);
      setError('');

      await createProduct(product);

      void navigate('/productos');
    } catch (err: unknown) {
      console.error('Error al crear el producto:', err);

      setError(isAxiosError(err) && err.response?.status === 503
        ? inventoryServiceUnavailable
        : 'No se pudo crear el producto. Verifica los datos e inténtalo nuevamente.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="card form-card">
      <Link className="back-link" to="/productos">Volver a productos</Link>
      <h1 ref={heading} tabIndex={-1}>Nuevo producto</h1>
      {error && <div className="form-error" role="alert">{error}</div>}
      <ProductForm onSubmit={handleCreateProduct} loading={loading} />
    </div>
  );
}

export default CreateProduct;
