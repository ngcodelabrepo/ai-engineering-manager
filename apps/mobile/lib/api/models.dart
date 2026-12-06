/// The parts of the API's answers the app uses.
class Organization {
  const Organization({required this.id, required this.name, required this.slug, required this.role});

  factory Organization.fromJson(Map<String, dynamic> json) => Organization(
        id: json['id'] as String,
        name: json['name'] as String,
        slug: json['slug'] as String? ?? '',
        role: json['role'] as String? ?? '',
      );

  final String id;
  final String name;
  final String slug;
  final String role;
}

class Me {
  const Me({required this.email, required this.name, required this.organizations});

  factory Me.fromJson(Map<String, dynamic> json) {
    final user = json['user'] as Map<String, dynamic>? ?? const {};
    final orgs = json['organizations'] as List<dynamic>? ?? const [];
    return Me(
      email: user['email'] as String? ?? '',
      name: user['name'] as String? ?? '',
      organizations: [
        for (final o in orgs) Organization.fromJson(o as Map<String, dynamic>),
      ],
    );
  }

  final String email;
  final String name;
  final List<Organization> organizations;
}

class Project {
  const Project({required this.id, required this.name, required this.status, required this.description});

  factory Project.fromJson(Map<String, dynamic> json) => Project(
        id: json['id'] as String,
        name: json['name'] as String,
        status: json['status'] as String? ?? '',
        description: json['description'] as String? ?? '',
      );

  final String id;
  final String name;
  final String status;
  final String description;
}
