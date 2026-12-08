"""Items have a numeric id, a title and a done flag."""

from dataclasses import dataclass


@dataclass
class Item:
    id: int
    title: str
    done: bool = False


class TodoList:
    def __init__(self) -> None:
        self._items: list[Item] = []
        self._next_id = 1

    def add(self, title: str) -> Item:
        item = Item(id=self._next_id, title=title)
        self._next_id += 1
        self._items.append(item)
        return item

    def get(self, item_id: int) -> Item | None:
        return next((i for i in self._items if i.id == item_id), None)

    def all(self) -> list[Item]:
        return list(self._items)
