-- Structure of the `public` schema of the real database, without data, for local use only.
-- Taken on 2026-12-25 with pg_dump 17 (no owners and no permissions). Load it with
-- scripts/local_database.py into an empty PostgreSQL 17. It is not a migration.

-- Only for local use: the minimum of Supabase that this structure needs.
SET LOCAL check_function_bodies = false;
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'authenticated') THEN
        CREATE ROLE authenticated NOLOGIN;
    END IF;
END $$;
CREATE SCHEMA auth;
CREATE TABLE auth.users (id uuid PRIMARY KEY);
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
    SELECT (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid
$$;

-- From here on, as in the real database.
CREATE TYPE public.estado_venta AS ENUM (
    'completada',
    'anulada'
);

CREATE TYPE public.forma_pago AS ENUM (
    'efectivo',
    'transferencia',
    'tarjeta',
    'credito'
);

CREATE TYPE public.tipo_identificacion AS ENUM (
    'cedula',
    'ruc',
    'pasaporte',
    'consumidor_final'
);

CREATE TYPE public.tipo_movimiento AS ENUM (
    'entrada',
    'salida'
);

CREATE FUNCTION public.anular_venta(p_venta_id bigint) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
    v_usuario_id bigint;
    r record;
begin
    if not es_admin() then
        raise exception 'Solo el administrador puede anular ventas';
    end if;

    select id into v_usuario_id from usuarios where auth_user_id = auth.uid();

    update ventas set estado = 'anulada'
    where id = p_venta_id and estado = 'completada';
    if not found then
        raise exception 'Venta inexistente o ya anulada';
    end if;

    for r in select producto_id, cantidad from detalle_venta where venta_id = p_venta_id loop
        insert into movimientos_inventario (producto_id, tipo, cantidad, motivo, usuario_id, venta_id)
        values (r.producto_id, 'entrada', r.cantidad, 'Anulación de venta', v_usuario_id, p_venta_id);
    end loop;
end $$;

CREATE FUNCTION public.aplicar_movimiento_stock() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
    if new.tipo = 'entrada' then
        update productos set stock_actual = stock_actual + new.cantidad
        where id = new.producto_id;
    else
        update productos set stock_actual = stock_actual - new.cantidad
        where id = new.producto_id and stock_actual >= new.cantidad;
        if not found then
            raise exception 'Stock insuficiente o producto inexistente (producto_id=%)', new.producto_id;
        end if;
    end if;
    return new;
end $$;

CREATE FUNCTION public.bloquear_modificacion() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
    raise exception 'La tabla % es de solo inserción', tg_table_name;
end $$;

CREATE FUNCTION public.es_admin() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
    select exists (
        select 1 from usuarios u join roles r on r.id = u.rol_id
        where u.auth_user_id = auth.uid() and u.activo and r.nombre = 'Administrador'
    );
$$;

CREATE FUNCTION public.es_usuario_activo() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
    select exists (select 1 from usuarios where auth_user_id = auth.uid() and activo);
$$;

CREATE FUNCTION public.registrar_venta(p_cliente_id bigint, p_forma_pago public.forma_pago, p_descuento numeric, p_items jsonb) RETURNS bigint
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
declare
    v_usuario_id bigint;
    v_venta_id   bigint;
    v_item       jsonb;
    v_prod       productos%rowtype;
    v_cant       integer;
    v_precio     numeric(12,2);
    v_linea      numeric(12,2);
    v_subtotal   numeric(12,2) := 0;
    v_gravado    numeric(12,2) := 0;
    v_iva_pct    numeric;
    v_factor     numeric;
    v_iva        numeric(12,2);
    v_descuento  numeric(12,2) := coalesce(p_descuento, 0);
begin
    select id into v_usuario_id from usuarios
    where auth_user_id = auth.uid() and activo;
    if v_usuario_id is null then
        raise exception 'Usuario no autorizado';
    end if;

    if p_items is null or jsonb_array_length(p_items) = 0 then
        raise exception 'La venta debe tener al menos un producto';
    end if;

    select valor::numeric into v_iva_pct from configuracion where clave = 'iva_porcentaje';

    insert into ventas (cliente_id, usuario_id, forma_pago)
    values (p_cliente_id, v_usuario_id, p_forma_pago)
    returning id into v_venta_id;

    for v_item in select * from jsonb_array_elements(p_items) loop
        v_cant := (v_item->>'cantidad')::integer;

        select * into v_prod from productos
        where id = (v_item->>'producto_id')::bigint and activo
        for update;
        if not found then
            raise exception 'Producto % no existe o está inactivo', v_item->>'producto_id';
        end if;

        -- Precio por escala de cantidad, o precio base
        select precio into v_precio from precios_cantidad
        where producto_id = v_prod.id and cantidad_minima <= v_cant
        order by cantidad_minima desc limit 1;
        v_precio := coalesce(v_precio, v_prod.precio_unitario);
        v_linea  := round(v_precio * v_cant, 2);

        insert into detalle_venta (venta_id, producto_id, cantidad, precio_unitario, subtotal)
        values (v_venta_id, v_prod.id, v_cant, v_precio, v_linea);

        -- El trigger descuenta el stock y falla si no alcanza
        insert into movimientos_inventario (producto_id, tipo, cantidad, motivo, usuario_id, venta_id)
        values (v_prod.id, 'salida', v_cant, 'Venta', v_usuario_id, v_venta_id);

        v_subtotal := v_subtotal + v_linea;
        if v_prod.aplica_iva then
            v_gravado := v_gravado + v_linea;
        end if;
    end loop;

    if v_descuento < 0 or v_descuento > v_subtotal then
        raise exception 'Descuento inválido';
    end if;

    v_factor := (v_subtotal - v_descuento) / v_subtotal;
    v_iva    := round(v_gravado * v_factor * v_iva_pct / 100, 2);

    update ventas
    set subtotal  = v_subtotal,
        descuento = v_descuento,
        iva       = v_iva,
        total     = v_subtotal - v_descuento + v_iva
    where id = v_venta_id;

    insert into comprobantes (venta_id, subtotal, iva, total)
    select id, subtotal - descuento, iva, total from ventas where id = v_venta_id;

    return v_venta_id;
end $$;

CREATE FUNCTION public.rls_auto_enable() RETURNS event_trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog'
    AS $$
DECLARE
  cmd record;
  tbl name;
BEGIN
  FOR cmd IN
    SELECT *
    FROM pg_event_trigger_ddl_commands()
    WHERE command_tag IN ('CREATE TABLE', 'CREATE TABLE AS', 'SELECT INTO')
      AND object_type IN ('table','partitioned table')
  LOOP
     IF cmd.schema_name IS NOT NULL AND cmd.schema_name IN ('public') AND cmd.schema_name NOT IN ('pg_catalog','information_schema') AND cmd.schema_name NOT LIKE 'pg_toast%' AND cmd.schema_name NOT LIKE 'pg_temp%' THEN
      BEGIN
        SELECT c.relname INTO tbl FROM pg_catalog.pg_class c WHERE c.oid = cmd.objid;
        EXECUTE format('alter table if exists %I.%I enable row level security', cmd.schema_name, tbl);
        RAISE LOG 'rls_auto_enable: enabled RLS on %', cmd.object_identity;
      EXCEPTION
        WHEN OTHERS THEN
          RAISE LOG 'rls_auto_enable: failed to enable RLS on %', cmd.object_identity;
      END;
     ELSE
        RAISE LOG 'rls_auto_enable: skip % (either system schema or not in enforced list: %.)', cmd.object_identity, cmd.schema_name;
     END IF;
  END LOOP;
END;
$$;

CREATE FUNCTION public.set_actualizado_en() RETURNS trigger
    LANGUAGE plpgsql
    AS $$
begin
    new.actualizado_en = now();
    return new;
end $$;

CREATE TABLE public.alembic_version (
    version_num character varying(32) NOT NULL
);

CREATE TABLE public.categorias (
    id bigint NOT NULL,
    nombre text NOT NULL
);

ALTER TABLE public.categorias ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.categorias_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE public.clientes (
    id bigint NOT NULL,
    tipo_identificacion public.tipo_identificacion DEFAULT 'cedula'::public.tipo_identificacion NOT NULL,
    identificacion text NOT NULL,
    nombres text NOT NULL,
    apellidos text,
    telefono text,
    correo text,
    direccion text,
    creado_en timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE public.clientes ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.clientes_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE SEQUENCE public.seq_comprobante
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

CREATE TABLE public.comprobantes (
    id bigint NOT NULL,
    venta_id bigint NOT NULL,
    numero text DEFAULT ('C-'::text || lpad((nextval('public.seq_comprobante'::regclass))::text, 9, '0'::text)) NOT NULL,
    fecha timestamp with time zone DEFAULT now() NOT NULL,
    subtotal numeric(12,2) NOT NULL,
    iva numeric(12,2) NOT NULL,
    total numeric(12,2) NOT NULL
);

ALTER TABLE public.comprobantes ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.comprobantes_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE public.configuracion (
    clave text NOT NULL,
    valor text NOT NULL,
    descripcion text
);

CREATE TABLE public.detalle_venta (
    id bigint NOT NULL,
    venta_id bigint NOT NULL,
    producto_id bigint NOT NULL,
    cantidad integer NOT NULL,
    precio_unitario numeric(12,2) NOT NULL,
    subtotal numeric(12,2) NOT NULL,
    CONSTRAINT detalle_venta_cantidad_check CHECK ((cantidad > 0)),
    CONSTRAINT detalle_venta_precio_unitario_check CHECK ((precio_unitario > (0)::numeric)),
    CONSTRAINT detalle_venta_subtotal_check CHECK ((subtotal > (0)::numeric))
);

ALTER TABLE public.detalle_venta ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.detalle_venta_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE public.idempotency_keys (
    id bigint NOT NULL,
    key text NOT NULL,
    route text NOT NULL,
    response_status integer NOT NULL,
    response_body jsonb NOT NULL,
    movement_id bigint,
    user_id bigint,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    request_hash text NOT NULL
);

COMMENT ON TABLE public.idempotency_keys IS 'Almacena las claves de idempotencia para evitar el procesamiento duplicado de solicitudes y conservar sus respuestas.';

ALTER TABLE public.idempotency_keys ALTER COLUMN id ADD GENERATED BY DEFAULT AS IDENTITY (
    SEQUENCE NAME public.idempotency_keys_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE public.movimientos_inventario (
    id bigint NOT NULL,
    producto_id bigint NOT NULL,
    tipo public.tipo_movimiento NOT NULL,
    cantidad integer NOT NULL,
    motivo text NOT NULL,
    notas text,
    fecha timestamp with time zone DEFAULT now() NOT NULL,
    usuario_id bigint NOT NULL,
    venta_id bigint,
    stock_anterior integer NOT NULL,
    stock_resultante integer NOT NULL,
    CONSTRAINT movimientos_inventario_cantidad_check CHECK ((cantidad > 0)),
    CONSTRAINT movimientos_inventario_stock_anterior_check CHECK ((stock_anterior >= 0)),
    CONSTRAINT movimientos_inventario_stock_resultante_check CHECK ((stock_resultante >= 0))
);

COMMENT ON COLUMN public.movimientos_inventario.stock_anterior IS 'Cantidad de unidades disponibles antes de registrar el movimiento de inventario.';

COMMENT ON COLUMN public.movimientos_inventario.stock_resultante IS 'Cantidad total de unidades disponibles después de registrar el movimiento de inventario.';

ALTER TABLE public.movimientos_inventario ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.movimientos_inventario_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE public.precios_cantidad (
    id bigint NOT NULL,
    producto_id bigint NOT NULL,
    cantidad_minima integer NOT NULL,
    precio numeric(12,2) NOT NULL,
    CONSTRAINT precios_cantidad_cantidad_minima_check CHECK ((cantidad_minima > 1)),
    CONSTRAINT precios_cantidad_precio_check CHECK ((precio > (0)::numeric))
);

ALTER TABLE public.precios_cantidad ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.precios_cantidad_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE SEQUENCE public.seq_codigo_producto
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

CREATE TABLE public.productos (
    id bigint NOT NULL,
    codigo text DEFAULT ('PRD-'::text || lpad((nextval('public.seq_codigo_producto'::regclass))::text, 5, '0'::text)) NOT NULL,
    nombre text NOT NULL,
    descripcion text,
    categoria_id bigint,
    precio_unitario numeric(12,2) NOT NULL,
    stock_actual integer DEFAULT 0 NOT NULL,
    stock_minimo integer DEFAULT 0 NOT NULL,
    aplica_iva boolean DEFAULT true NOT NULL,
    activo boolean DEFAULT true NOT NULL,
    creado_en timestamp with time zone DEFAULT now() NOT NULL,
    actualizado_en timestamp with time zone DEFAULT now() NOT NULL,
    talla text,
    CONSTRAINT productos_precio_unitario_check CHECK ((precio_unitario > (0)::numeric)),
    CONSTRAINT productos_stock_actual_check CHECK ((stock_actual >= 0)),
    CONSTRAINT productos_stock_minimo_check CHECK ((stock_minimo >= 0))
);

ALTER TABLE public.productos ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.productos_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE public.roles (
    id smallint NOT NULL,
    nombre text NOT NULL
);

ALTER TABLE public.roles ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.roles_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE TABLE public.usuarios (
    id bigint NOT NULL,
    auth_user_id uuid NOT NULL,
    nombre text NOT NULL,
    correo text NOT NULL,
    rol_id smallint NOT NULL,
    activo boolean DEFAULT true NOT NULL,
    creado_en timestamp with time zone DEFAULT now() NOT NULL
);

ALTER TABLE public.usuarios ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.usuarios_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

CREATE VIEW public.v_inventario_actual WITH (security_invoker='true') AS
 SELECT p.codigo,
    p.nombre,
    c.nombre AS categoria,
    p.stock_actual,
    p.stock_minimo,
    p.precio_unitario,
    p.activo
   FROM (public.productos p
     LEFT JOIN public.categorias c ON ((c.id = p.categoria_id)));

CREATE TABLE public.ventas (
    id bigint NOT NULL,
    cliente_id bigint NOT NULL,
    usuario_id bigint NOT NULL,
    fecha timestamp with time zone DEFAULT now() NOT NULL,
    subtotal numeric(12,2) DEFAULT 0 NOT NULL,
    descuento numeric(12,2) DEFAULT 0 NOT NULL,
    iva numeric(12,2) DEFAULT 0 NOT NULL,
    total numeric(12,2) DEFAULT 0 NOT NULL,
    forma_pago public.forma_pago DEFAULT 'efectivo'::public.forma_pago NOT NULL,
    estado public.estado_venta DEFAULT 'completada'::public.estado_venta NOT NULL,
    CONSTRAINT ventas_descuento_check CHECK ((descuento >= (0)::numeric)),
    CONSTRAINT ventas_iva_check CHECK ((iva >= (0)::numeric)),
    CONSTRAINT ventas_subtotal_check CHECK ((subtotal >= (0)::numeric)),
    CONSTRAINT ventas_total_check CHECK ((total >= (0)::numeric))
);

CREATE VIEW public.v_productos_mas_vendidos WITH (security_invoker='true') AS
 SELECT p.id,
    p.codigo,
    p.nombre,
    sum(d.cantidad) AS unidades_vendidas,
    sum(d.subtotal) AS total_vendido
   FROM ((public.detalle_venta d
     JOIN public.ventas v ON (((v.id = d.venta_id) AND (v.estado = 'completada'::public.estado_venta))))
     JOIN public.productos p ON ((p.id = d.producto_id)))
  GROUP BY p.id, p.codigo, p.nombre
  ORDER BY (sum(d.cantidad)) DESC;

CREATE VIEW public.v_stock_bajo WITH (security_invoker='true') AS
 SELECT id,
    codigo,
    nombre,
    stock_actual,
    stock_minimo
   FROM public.productos p
  WHERE (activo AND (stock_actual <= stock_minimo));

CREATE VIEW public.v_ventas_por_dia WITH (security_invoker='true') AS
 SELECT (date_trunc('day'::text, fecha))::date AS dia,
    count(*) AS num_ventas,
    sum(subtotal) AS subtotal,
    sum(descuento) AS descuentos,
    sum(iva) AS iva,
    sum(total) AS ingresos
   FROM public.ventas
  WHERE (estado = 'completada'::public.estado_venta)
  GROUP BY ((date_trunc('day'::text, fecha))::date)
  ORDER BY ((date_trunc('day'::text, fecha))::date) DESC;

ALTER TABLE public.ventas ALTER COLUMN id ADD GENERATED ALWAYS AS IDENTITY (
    SEQUENCE NAME public.ventas_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1
);

ALTER TABLE ONLY public.alembic_version
    ADD CONSTRAINT alembic_version_pkc PRIMARY KEY (version_num);

ALTER TABLE ONLY public.categorias
    ADD CONSTRAINT categorias_nombre_key UNIQUE (nombre);

ALTER TABLE ONLY public.categorias
    ADD CONSTRAINT categorias_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.clientes
    ADD CONSTRAINT clientes_identificacion_key UNIQUE (identificacion);

ALTER TABLE ONLY public.clientes
    ADD CONSTRAINT clientes_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.comprobantes
    ADD CONSTRAINT comprobantes_numero_key UNIQUE (numero);

ALTER TABLE ONLY public.comprobantes
    ADD CONSTRAINT comprobantes_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.comprobantes
    ADD CONSTRAINT comprobantes_venta_id_key UNIQUE (venta_id);

ALTER TABLE ONLY public.configuracion
    ADD CONSTRAINT configuracion_pkey PRIMARY KEY (clave);

ALTER TABLE ONLY public.detalle_venta
    ADD CONSTRAINT detalle_venta_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.idempotency_keys
    ADD CONSTRAINT idempotency_keys_created_at_key UNIQUE (key);

ALTER TABLE ONLY public.idempotency_keys
    ADD CONSTRAINT idempotency_keys_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.movimientos_inventario
    ADD CONSTRAINT movimientos_inventario_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.precios_cantidad
    ADD CONSTRAINT precios_cantidad_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.precios_cantidad
    ADD CONSTRAINT precios_cantidad_producto_id_cantidad_minima_key UNIQUE (producto_id, cantidad_minima);

ALTER TABLE ONLY public.productos
    ADD CONSTRAINT productos_codigo_key UNIQUE (codigo);

ALTER TABLE ONLY public.productos
    ADD CONSTRAINT productos_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.roles
    ADD CONSTRAINT roles_nombre_key UNIQUE (nombre);

ALTER TABLE ONLY public.roles
    ADD CONSTRAINT roles_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.usuarios
    ADD CONSTRAINT usuarios_auth_user_id_key UNIQUE (auth_user_id);

ALTER TABLE ONLY public.usuarios
    ADD CONSTRAINT usuarios_correo_key UNIQUE (correo);

ALTER TABLE ONLY public.usuarios
    ADD CONSTRAINT usuarios_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.ventas
    ADD CONSTRAINT ventas_pkey PRIMARY KEY (id);

CREATE INDEX idx_detalle_producto ON public.detalle_venta USING btree (producto_id);

CREATE INDEX idx_detalle_venta ON public.detalle_venta USING btree (venta_id);

CREATE INDEX idx_mov_fecha ON public.movimientos_inventario USING btree (fecha);

CREATE INDEX idx_mov_producto_fecha ON public.movimientos_inventario USING btree (producto_id, fecha);

CREATE INDEX idx_productos_categoria ON public.productos USING btree (categoria_id);

CREATE INDEX idx_productos_nombre ON public.productos USING gin (to_tsvector('spanish'::regconfig, nombre));

CREATE INDEX idx_ventas_cliente ON public.ventas USING btree (cliente_id);

CREATE INDEX idx_ventas_fecha ON public.ventas USING btree (fecha);

CREATE TRIGGER trg_movimiento_stock AFTER INSERT ON public.movimientos_inventario FOR EACH ROW EXECUTE FUNCTION public.aplicar_movimiento_stock();

CREATE TRIGGER trg_movimientos_inmutables BEFORE DELETE OR UPDATE ON public.movimientos_inventario FOR EACH ROW EXECUTE FUNCTION public.bloquear_modificacion();

CREATE TRIGGER trg_productos_actualizado BEFORE UPDATE ON public.productos FOR EACH ROW EXECUTE FUNCTION public.set_actualizado_en();

ALTER TABLE ONLY public.comprobantes
    ADD CONSTRAINT comprobantes_venta_id_fkey FOREIGN KEY (venta_id) REFERENCES public.ventas(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.detalle_venta
    ADD CONSTRAINT detalle_venta_producto_id_fkey FOREIGN KEY (producto_id) REFERENCES public.productos(id);

ALTER TABLE ONLY public.detalle_venta
    ADD CONSTRAINT detalle_venta_venta_id_fkey FOREIGN KEY (venta_id) REFERENCES public.ventas(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.idempotency_keys
    ADD CONSTRAINT idempotency_keys_movement_id_fkey FOREIGN KEY (movement_id) REFERENCES public.movimientos_inventario(id);

ALTER TABLE ONLY public.idempotency_keys
    ADD CONSTRAINT idempotency_keys_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.usuarios(id);

ALTER TABLE ONLY public.movimientos_inventario
    ADD CONSTRAINT movimientos_inventario_producto_id_fkey FOREIGN KEY (producto_id) REFERENCES public.productos(id);

ALTER TABLE ONLY public.movimientos_inventario
    ADD CONSTRAINT movimientos_inventario_usuario_id_fkey FOREIGN KEY (usuario_id) REFERENCES public.usuarios(id);

ALTER TABLE ONLY public.movimientos_inventario
    ADD CONSTRAINT movimientos_inventario_venta_id_fkey FOREIGN KEY (venta_id) REFERENCES public.ventas(id);

ALTER TABLE ONLY public.precios_cantidad
    ADD CONSTRAINT precios_cantidad_producto_id_fkey FOREIGN KEY (producto_id) REFERENCES public.productos(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.productos
    ADD CONSTRAINT productos_categoria_id_fkey FOREIGN KEY (categoria_id) REFERENCES public.categorias(id);

ALTER TABLE ONLY public.usuarios
    ADD CONSTRAINT usuarios_auth_user_id_fkey FOREIGN KEY (auth_user_id) REFERENCES auth.users(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.usuarios
    ADD CONSTRAINT usuarios_rol_id_fkey FOREIGN KEY (rol_id) REFERENCES public.roles(id);

ALTER TABLE ONLY public.ventas
    ADD CONSTRAINT ventas_cliente_id_fkey FOREIGN KEY (cliente_id) REFERENCES public.clientes(id);

ALTER TABLE ONLY public.ventas
    ADD CONSTRAINT ventas_usuario_id_fkey FOREIGN KEY (usuario_id) REFERENCES public.usuarios(id);

CREATE POLICY admin_categorias ON public.categorias TO authenticated USING (public.es_admin()) WITH CHECK (public.es_admin());

CREATE POLICY admin_config ON public.configuracion TO authenticated USING (public.es_admin()) WITH CHECK (public.es_admin());

CREATE POLICY admin_precios ON public.precios_cantidad TO authenticated USING (public.es_admin()) WITH CHECK (public.es_admin());

CREATE POLICY admin_productos ON public.productos TO authenticated USING (public.es_admin()) WITH CHECK (public.es_admin());

CREATE POLICY admin_roles ON public.roles TO authenticated USING (public.es_admin()) WITH CHECK (public.es_admin());

ALTER TABLE public.alembic_version ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.categorias ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.clientes ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.comprobantes ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.configuracion ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.detalle_venta ENABLE ROW LEVEL SECURITY;

CREATE POLICY editar_clientes ON public.clientes FOR UPDATE TO authenticated USING (public.es_usuario_activo()) WITH CHECK (public.es_usuario_activo());

CREATE POLICY escribir_clientes ON public.clientes FOR INSERT TO authenticated WITH CHECK (public.es_usuario_activo());

ALTER TABLE public.idempotency_keys ENABLE ROW LEVEL SECURITY;

CREATE POLICY insertar_movimientos ON public.movimientos_inventario FOR INSERT TO authenticated WITH CHECK ((public.es_usuario_activo() AND ((tipo = 'salida'::public.tipo_movimiento) OR public.es_admin())));

CREATE POLICY lectura_categorias ON public.categorias FOR SELECT TO authenticated USING (public.es_usuario_activo());

CREATE POLICY lectura_clientes ON public.clientes FOR SELECT TO authenticated USING (public.es_usuario_activo());

CREATE POLICY lectura_comprob ON public.comprobantes FOR SELECT TO authenticated USING (public.es_usuario_activo());

CREATE POLICY lectura_config ON public.configuracion FOR SELECT TO authenticated USING (public.es_usuario_activo());

CREATE POLICY lectura_detalle ON public.detalle_venta FOR SELECT TO authenticated USING (public.es_usuario_activo());

CREATE POLICY lectura_mov ON public.movimientos_inventario FOR SELECT TO authenticated USING (public.es_usuario_activo());

CREATE POLICY lectura_precios ON public.precios_cantidad FOR SELECT TO authenticated USING (public.es_usuario_activo());

CREATE POLICY lectura_productos ON public.productos FOR SELECT TO authenticated USING (public.es_usuario_activo());

CREATE POLICY lectura_roles ON public.roles FOR SELECT TO authenticated USING (public.es_usuario_activo());

CREATE POLICY lectura_ventas ON public.ventas FOR SELECT TO authenticated USING (public.es_usuario_activo());

ALTER TABLE public.movimientos_inventario ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.precios_cantidad ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.productos ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.roles ENABLE ROW LEVEL SECURITY;

ALTER TABLE public.usuarios ENABLE ROW LEVEL SECURITY;

CREATE POLICY usuarios_admin ON public.usuarios TO authenticated USING (public.es_admin()) WITH CHECK (public.es_admin());

CREATE POLICY usuarios_propio ON public.usuarios FOR SELECT TO authenticated USING (((auth_user_id = auth.uid()) OR public.es_admin()));

ALTER TABLE public.ventas ENABLE ROW LEVEL SECURITY;
