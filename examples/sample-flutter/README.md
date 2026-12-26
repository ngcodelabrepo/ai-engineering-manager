# Sample Flutter app (evaluation suite `sample-flutter`)

A small shopping cart: a `Cart` model, a `CartSummary` widget and an app (`CartApp` in
`lib/main.dart`) with a home screen, with unit and widget tests.
The AIEM evaluation suite `sample-flutter` asks the Flutter developer agent to extend it.

Push this folder's contents to the default branch of a repository and link that repository to the
suite's project (see `docs/evals.md`). `flutter test` must pass on the default branch.

## Case T-4: an integration test (MD-4)

Case T-4 passes only if QA adds an integration test (`integration_test/`) and it passes on an
Android emulator in CI. That needs two things in the evaluation repository, once:

1. The Android project: run `flutter create --platforms=android --project-name sample_cart .` in
   the repository and commit what it generates (`android/`, and any `.metadata` changes). Keep
   this folder's `lib/` and `test/` as they are.
2. The platform's CI workflow on the default branch: on the project's **Repository** page,
   **Propose the CI workflow**, then merge that pull request.

Without them, QA is told not to write integration tests (nothing would run them), and T-4 scores
as partial at best.
