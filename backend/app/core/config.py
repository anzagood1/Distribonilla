from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    # La URL de conexión a Supabase (PostgreSQL)
    VITE_SUPABASE_URL: str
    VITE_SUPABASE_PUBLISHABLE_KEY: str
    DATABASE_URL: str
    CORS_ORIGINS: str = ""
    # Render la define en cada despliegue
    RENDER_GIT_COMMIT: str | None = None

    # Pydantic buscará automáticamente estas variables en el archivo .env
    model_config = SettingsConfigDict(
        env_file=(".env", "../.env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )


# Instancia global para usar en toda la app
settings = Settings()
