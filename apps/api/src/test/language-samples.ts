/** MC-3: tiny Python and Go repositories for the sandbox tests. */

/** Python with requirements.txt: `six` is not in the image, so the run downloads it. */
export const PYTHON_SAMPLE: Record<string, string> = {
  ".gitignore": "__pycache__/\n.pytest_cache/\n",
  "requirements.txt": "six==1.17.0\n",
  // MC-4: ruff is configured, so the platform runs it after the tests.
  "ruff.toml": "line-length = 100\n",
  "calc.py":
    "import six\n\n\ndef add(a, b):\n    return a + b\n\n\ndef label(x):\n    return six.text_type(x)\n",
  "tests/test_calc.py":
    "from calc import add, label\n\n\ndef test_add():\n    assert add(2, 3) == 5\n\n\ndef test_label():\n    assert label(7) == '7'\n",
};

/** Go module without dependencies. */
export const GO_SAMPLE: Record<string, string> = {
  "go.mod": "module example.com/calc\n\ngo 1.21\n",
  "calc.go": "package calc\n\n// Add adds two numbers.\nfunc Add(a, b int) int { return a + b }\n",
  "calc_test.go":
    'package calc\n\nimport "testing"\n\nfunc TestAdd(t *testing.T) {\n\tif got := Add(2, 3); got != 5 {\n\t\tt.Fatalf("Add(2, 3) = %d", got)\n\t}\n}\n',
};
