import 'package:flutter/material.dart';

void main() {
  runApp(const AiemApp());
}

/// Companion app shell. Approvals, notifications and monitoring arrive in
/// Milestone MD; M0-1 only proves the app builds and tests in CI.
class AiemApp extends StatelessWidget {
  const AiemApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'AI Engineering Manager',
      theme: ThemeData(colorSchemeSeed: Colors.indigo, useMaterial3: true),
      home: const Scaffold(
        body: Center(
          child: Text('AI Engineering Manager'),
        ),
      ),
    );
  }
}
