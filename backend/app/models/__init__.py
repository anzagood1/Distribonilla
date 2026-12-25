"""Foreign keys join these modules, so importing one registers every table."""

from app.models import inventory, item, sale

__all__ = ["inventory", "item", "sale"]
