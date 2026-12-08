from todo import TodoList


def test_add_returns_items_with_increasing_ids():
    todos = TodoList()
    first = todos.add("Write tests")
    second = todos.add("Ship")
    assert (first.id, second.id) == (1, 2)
    assert [i.title for i in todos.all()] == ["Write tests", "Ship"]


def test_get_returns_none_for_unknown_ids():
    todos = TodoList()
    todos.add("Only")
    assert todos.get(1).title == "Only"
    assert todos.get(99) is None
