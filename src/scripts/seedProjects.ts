import "dotenv/config";
import { Prisma } from "../generated/prisma/client";
import { prisma } from "../lib/prisma";

const inputJson = (value: unknown) => value as Prisma.InputJsonValue;

const defaultProjects = [
  {
    slug: "pilot-react-portfolio",
    title: "Mid-Path React Portfolio (AI Pilot)",
    stage: "FS_0" as const,
    mode: "INDIVIDUAL" as const,
    status: "PUBLISHED" as const,
    isAiReviewPilot: true,
    requiresAutomatedTests: false,
    requiresGitHubActionsEvidence: false,
    description:
      "Build a responsive personal engineering portfolio using React and TypeScript to showcase your projects, skills, and technical writing.",
    problemStatement:
      "Students transitioning into full-stack engineering need a clean, structured web presence that communicates real technical work rather than static boilerplate.",
    learningObjectives: [
      "Structure reusable React components with clean TypeScript props and state boundaries.",
      "Implement responsive layouts, accessible navigation, and client-side routing.",
      "Deploy a production-ready frontend bundle and document setup clearly.",
    ],
    prerequisites: ["HTML & CSS", "JavaScript", "React.js fundamentals", "Git & GitHub"],
    functionalRequirements: [
      "Hero/overview section introducing your engineering focus.",
      "Filterable or categorized projects showcase with problem, stack, and live/repo links.",
      "Skills and learning milestones section.",
      "Contact or inquiry section with client-side validation.",
    ],
    technicalRequirements: [
      "Built with React with modular components.",
      "Responsive across mobile and desktop viewports.",
      "Clean README with local setup and deployment instructions.",
    ],
    constraints: [
      "Avoid copying single-file tutorial templates verbatim.",
      "Do not commit build artifacts, node_modules, or environment secrets.",
    ],
    expectedDeliverables: [
      "Public GitHub repository with clean commit history and README.",
      "Optional live deployment URL (Vercel, Netlify, or GitHub Pages).",
    ],
    evaluationRubric: [
      {
        key: "functional-completeness",
        title: "Functional Completeness",
        dimension: "FUNCTIONAL_COMPLETENESS",
        description: "All required portfolio sections work cleanly without broken links or placeholder lorem ipsum.",
        required: true,
      },
      {
        key: "react-implementation",
        title: "React Implementation",
        dimension: "REACT_IMPLEMENTATION",
        description: "Components are modular,and avoid unnecessary state duplication.",
        required: true,
      },
      {
        key: "code-organization",
        title: "Code Organization",
        dimension: "CODE_ORGANIZATION",
        description: "Clear directory layout and readable naming conventions.",
        required: true,
      },
      {
        key: "documentation",
        title: "Documentation",
        dimension: "DOCUMENTATION",
        description: "README explains architecture, setup, and live link.",
        required: true,
      },
    ],
    referenceResources: [
      { title: "React Official Documentation", url: "https://react.dev/learn", type: "DOCUMENTATION" },
    ],
    submissionInstructions:
      "Push your code to a public GitHub repository with a complete README.md, then submit the repository URL below.",
  },
  {
    slug: "fs0-general-ecommerce",
    title: "General E-commerce Application",
    stage: "FS_0" as const,
    mode: "INDIVIDUAL" as const,
    status: "PUBLISHED" as const,
    isAiReviewPilot: false,
    requiresAutomatedTests: true,
    requiresGitHubActionsEvidence: false,
    description:
      "FS-0 Core Milestone: Build a complete full-stack e-commerce application covering authentication, product catalog, cart, orders, database persistence, and tests.",
    problemStatement:
      "Demonstrate the foundational ability to design, connect, and ship an end-to-end web application across frontend, API, database, and authentication layers.",
    learningObjectives: [
      "Design normalized database tables for users, products, carts, and orders.",
      "Build authenticated REST APIs with input validation and proper error handling.",
      "Connect a React frontend to real backend state and verify core flows with tests.",
    ],
    prerequisites: [
      "HTML, CSS, JavaScript, TypeScript",
      "React.js",
      "Node.js & Express",
      "Relational or document databases",
      "Authentication",
    ],
    functionalRequirements: [
      "User signup, login, and role-aware protected routes.",
      "Product listing, search/filtering, and product detail views.",
      "Persistent shopping cart and checkout/order placement flow.",
      "Order history for buyers and product inventory management for admins.",
    ],
    technicalRequirements: [
      "Backend API built with Node.js/Express and persistent database storage.",
      "Password hashing, token/session handling, and backend authorization checks.",
      "Consistent input validation and structured error responses.",
      "Automated tests covering key API or domain flows and basic deployment configuration.",
    ],
    constraints: [
      "Must be an individual submission with original implementation.",
      "Never store plaintext passwords or commit .env secrets.",
    ],
    expectedDeliverables: [
      "Public GitHub repository containing frontend, backend, schema/migrations, and tests.",
      "README covering setup, environment variables, architecture, and test instructions.",
    ],
    evaluationRubric: [
      {
        key: "functional-completeness",
        title: "Functional Completeness",
        dimension: "FUNCTIONAL_COMPLETENESS",
        description: "Catalog, cart, order creation, and user auth flows work end-to-end.",
        required: true,
      },
      {
        key: "api-design",
        title: "API Design",
        dimension: "API_DESIGN",
        description: "REST endpoints use clear semantics, status codes, and payload contracts.",
        required: true,
      },
      {
        key: "database-design",
        title: "Database Design",
        dimension: "DATABASE_DESIGN",
        description: "Schema models relationships, constraints, and indexes cleanly.",
        required: true,
      },
      {
        key: "auth-and-authz",
        title: "Authentication & Authorization",
        dimension: "AUTH_AND_AUTHZ",
        description: "Protected operations enforce authentication and ownership/role checks on the backend.",
        required: true,
      },
      {
        key: "testing",
        title: "Testing",
        dimension: "TESTING",
        description: "Core business logic or API endpoints have automated tests.",
        required: true,
      },
    ],
    referenceResources: [
      { title: "OWASP Top 10 Overview", url: "https://owasp.org/www-project-top-ten/", type: "DOCUMENTATION" },
    ],
    submissionInstructions:
      "Submit your public GitHub repository URL containing both client and server code, database schema, and a README explaining how to run and test the application.",
  },
  {
    slug: "pilot-mern-task-manager",
    title: "MERN Task Manager (AI Pilot)",
    stage: "FS_0" as const,
    mode: "INDIVIDUAL" as const,
    status: "PUBLISHED" as const,
    isAiReviewPilot: true,
    requiresAutomatedTests: true,
    requiresGitHubActionsEvidence: true,
    description:
      "Build a full-stack task and workflow manager demonstrating clean API architecture, authentication, validation, error handling, and CI workflow checks.",
    problemStatement:
      "Students need to prove they can build a maintainable full-stack application with disciplined validation, automated CI checks, and clear separation of concerns.",
    learningObjectives: [
      "Implement secure user-scoped CRUD APIs with strict ownership checks.",
      "Configure GitHub Actions CI checks for linting, building, and automated tests.",
      "Handle loading, empty, and error states gracefully across the UI.",
    ],
    prerequisites: ["React.js", "Node.js & Express", "Databases", "Basic Testing", "GitHub Actions"],
    functionalRequirements: [
      "Authenticated workspace for creating, filtering, updating, and deleting tasks.",
      "Task status transitions, priority levels, and due dates.",
      "User-isolated task data enforced on the server.",
    ],
    technicalRequirements: [
      "MERN / full-stack architecture with validation and error-handling middleware.",
      "GitHub Actions CI workflow running tests/build on push or pull request.",
    ],
    constraints: [
      "All authorization must be verified on the backend.",
      "CI workflow must run genuine checks rather than no-op steps.",
    ],
    expectedDeliverables: [
      "Public GitHub repository with `.github/workflows` CI configuration.",
      "README documenting API endpoints and test coverage.",
    ],
    evaluationRubric: [
      {
        key: "backend-architecture",
        title: "Backend Architecture",
        dimension: "BACKEND_ARCHITECTURE",
        description: "Routes, controllers, services, and validation are cleanly separated.",
        required: true,
      },
      {
        key: "input-validation",
        title: "Input Validation",
        dimension: "INPUT_VALIDATION",
        description: "Invalid inputs return clear 4xx responses without crashing the server.",
        required: true,
      },
      {
        key: "error-handling",
        title: "Error Handling",
        dimension: "ERROR_HANDLING",
        description: "Centralized error handling avoids leaking stack traces or secrets.",
        required: true,
      },
      {
        key: "testing",
        title: "Testing & CI",
        dimension: "TESTING",
        description: "Automated tests and GitHub Actions workflow verify core functionality.",
        required: true,
      },
    ],
    referenceResources: [
      { title: "GitHub Actions Quickstart", url: "https://docs.github.com/en/actions/quickstart", type: "DOCUMENTATION" },
    ],
    submissionInstructions:
      "Push your full-stack codebase and `.github/workflows` CI configuration to a public GitHub repository and submit the repository URL.",
  },
  {
    slug: "fs1-individual-real-product",
    title: "FS-1: Individual Real-Product Project",
    stage: "FS_1" as const,
    mode: "INDIVIDUAL" as const,
    status: "PUBLISHED" as const,
    isAiReviewPilot: false,
    requiresAutomatedTests: false,
    requiresGitHubActionsEvidence: true,
    description:
      "Early-Stage Startup Engineer Capstone: Identify a real-world problem, define target users and requirements, build an MVP with production engineering practices, deploy it, and iterate from feedback.",
    problemStatement:
      "Real engineering starts with problem discovery, not cloning tutorials. Identify an authentic user pain point and ship a reliable, secure, observable MVP.",
    learningObjectives: [
      "Define a concrete problem statement, target user persona, and scoped MVP.",
      "Apply production practices: Docker, CI, validation, structured logging, security headers, and async jobs/notifications where appropriate.",
      "Deploy a live MVP, gather real feedback, and iterate cleanly.",
    ],
    prerequisites: [
      "FS-0 Core Milestone Approved",
      "Production deployment & environment management",
      "Docker & CI fundamentals",
      "Security, validation, and logging fundamentals",
    ],
    functionalRequirements: [
      "Clear problem definition and target user workflow documented in the repository.",
      "End-to-end working MVP solving the core problem.",
      "Live deployed application accessible over HTTPS.",
      "Documented feedback or iteration log showing improvements made after initial MVP.",
    ],
    technicalRequirements: [
      "Containerized or reproducible deployment setup (Docker / CI pipeline).",
      "Input validation, centralized error handling, structured logging, and security fundamentals.",
      "Clean API design and responsive user interface.",
    ],
    constraints: [
      "Must NOT be a tutorial-style clone (no generic todo/Netflix/Spotify clones).",
      "Must be deployed and verifiable via public GitHub repository and live URL.",
    ],
    expectedDeliverables: [
      "Public GitHub repository with architecture notes, problem definition, and iteration changelog.",
      "Live HTTPS deployment URL.",
    ],
    evaluationRubric: [
      {
        key: "problem-and-completeness",
        title: "Problem Clarity & MVP Completeness",
        dimension: "FUNCTIONAL_COMPLETENESS",
        description: "Solves a clear real-world problem with a cohesive, working MVP.",
        required: true,
      },
      {
        key: "security-fundamentals",
        title: "Security & Validation",
        dimension: "SECURITY_FUNDAMENTALS",
        description: "Protects auth boundaries, validates untrusted inputs, and keeps secrets out of git.",
        required: true,
      },
      {
        key: "deployment",
        title: "Production Deployment & CI",
        dimension: "DEPLOYMENT",
        description: "Includes reproducible build/Docker/CI setup and a working live deployment.",
        required: true,
      },
      {
        key: "maintainability",
        title: "Maintainability & Observability",
        dimension: "MAINTAINABILITY",
        description: "Includes clean modular structure, error handling, logging, and documentation.",
        required: true,
      },
    ],
    referenceResources: [
      { title: "Docker Getting Started", url: "https://docs.docker.com/get-started/", type: "DOCUMENTATION" },
    ],
    submissionInstructions:
      "Submit your public GitHub repository URL and live HTTPS deployment URL. Include a problem statement, architecture overview, and user-feedback iteration notes in your README.",
  },
];

export interface SeedPathSummary {
  id: string;
  title: string;
  role: { title: string };
  pathNodes: Array<{
    node: {
      id: string;
      title: string;
      technologies: string[];
    };
  }>;
}

export const classifySeedPathStack = (path: SeedPathSummary) => {
  const pathText = `${path.role.title} ${path.title}`;
  const isFullStackOrMern = /full[- ]?stack|mern/i.test(pathText);
  const reactNode = path.pathNodes.find((link) =>
    /\breact\b/i.test(`${link.node.title} ${link.node.technologies.join(" ")}`),
  )?.node;
  const hasNodeExpress = path.pathNodes.some((link) =>
    /\b(node\.?js|express)\b/i.test(`${link.node.title} ${link.node.technologies.join(" ")}`),
  );
  const isNonMernStack = /\b(java|python|spring|django|flask|golang|ruby|rails|dotnet|\.net)\b/i.test(pathText);
  const isMernPath = /\bmern\b/i.test(pathText) || (Boolean(reactNode) && hasNodeExpress && !isNonMernStack);
  const lastNode = path.pathNodes[path.pathNodes.length - 1]?.node;

  return { isFullStackOrMern, isMernPath, reactNode, lastNode };
};

export const buildDefaultPathProjectLinks = (path: SeedPathSummary) => {
  const { isFullStackOrMern, isMernPath, reactNode, lastNode } = classifySeedPathStack(path);
  if (!isFullStackOrMern) return [];

  const rawLinks: Array<{
    slug: string;
    nodeId: string | null;
    stage: "FS_0" | "FS_1";
    isProgressionRequirement: boolean;
  }> = [];

  if (reactNode) {
    rawLinks.push({
      slug: "pilot-react-portfolio",
      nodeId: reactNode.id,
      stage: "FS_0",
      isProgressionRequirement: true,
    });
  }

  rawLinks.push({
    slug: "fs0-general-ecommerce",
    nodeId: null,
    stage: "FS_0",
    isProgressionRequirement: true,
  });

  if (isMernPath) {
    rawLinks.push({
      slug: "pilot-mern-task-manager",
      nodeId: lastNode && lastNode.id !== reactNode?.id ? lastNode.id : null,
      stage: "FS_0",
      isProgressionRequirement: false,
    });
  }

  rawLinks.push({
    slug: "fs1-individual-real-product",
    nodeId: null,
    stage: "FS_1",
    isProgressionRequirement: true,
  });

  return rawLinks.map((link, index) => ({
    ...link,
    order: index + 1,
  }));
};

async function main() {
  const admin = await prisma.user.findFirst({
    where: { role: "ADMIN" },
    orderBy: { createdAt: "asc" },
    select: { id: true, email: true },
  });

  if (!admin) {
    console.log("No ADMIN user found. Create an admin account first before seeding default projects.");
    return;
  }

  const projectIdsBySlug = new Map<string, string>();
  for (const item of defaultProjects) {
    const existing = await prisma.project.findUnique({
      where: { slug: item.slug },
      select: { id: true, title: true },
    });

    if (existing) {
      projectIdsBySlug.set(item.slug, existing.id);
      console.log(`Preserved existing project "${existing.title}" (${item.slug}).`);
      continue;
    }

    const created = await prisma.project.create({
      data: {
        slug: item.slug,
        title: item.title,
        description: item.description,
        problemStatement: item.problemStatement,
        learningObjectivesJson: inputJson(item.learningObjectives),
        prerequisitesJson: inputJson(item.prerequisites),
        functionalRequirementsJson: inputJson(item.functionalRequirements),
        technicalRequirementsJson: inputJson(item.technicalRequirements),
        constraintsJson: inputJson(item.constraints),
        expectedDeliverablesJson: inputJson(item.expectedDeliverables),
        evaluationRubricJson: inputJson(item.evaluationRubric),
        referenceResourcesJson: inputJson(item.referenceResources),
        submissionInstructions: item.submissionInstructions,
        stage: item.stage,
        mode: item.mode,
        status: item.status,
        isAiReviewPilot: item.isAiReviewPilot,
        requiresAutomatedTests: item.requiresAutomatedTests,
        requiresGitHubActionsEvidence: item.requiresGitHubActionsEvidence,
        createdById: admin.id,
      },
      select: { id: true, title: true },
    });
    projectIdsBySlug.set(item.slug, created.id);
    console.log(`Created configurable project "${created.title}" (${item.slug}).`);
  }

  // Inspect existing Full-Stack / MERN paths without overwriting valid admin customizations.
  const paths = await prisma.path.findMany({
    include: {
      role: { select: { id: true, title: true } },
      pathNodes: {
        orderBy: { order: "asc" },
        include: {
          node: {
            select: {
              id: true,
              title: true,
              technologies: true,
              nodeType: true,
              projectId: true,
            },
          },
        },
      },
    },
  });

  for (const path of paths) {
    const { isFullStackOrMern } = classifySeedPathStack(path);
    if (!isFullStackOrMern) continue;

    const existingProjectNodes = path.pathNodes.filter((link) => link.node.nodeType === "PROJECT");
    if (existingProjectNodes.length > 0) {
      console.log(`Path "${path.title}" already has ${existingProjectNodes.length} project node(s); skipping automatic linking.`);
      continue;
    }

    const linksToCreate = buildDefaultPathProjectLinks(path);
    if (!linksToCreate.length) continue;

    await prisma.$transaction(async (tx) => {
      const orderedNodes: Array<{
        nodeId: string;
        isProgressionRequirement: boolean;
      }> = [];

      const lessonLinks = path.pathNodes.filter((link) => link.node.nodeType === "LESSON");
      for (const lessonLink of lessonLinks) {
        orderedNodes.push({
          nodeId: lessonLink.nodeId,
          isProgressionRequirement: true,
        });
        for (const link of linksToCreate) {
          if (link.nodeId === lessonLink.nodeId) {
            const projectId = projectIdsBySlug.get(link.slug);
            const projectDef = defaultProjects.find((p) => p.slug === link.slug);
            if (!projectId || !projectDef) continue;
            const createdNode = await tx.learningNode.create({
              data: {
                roleId: path.roleId,
                nodeType: "PROJECT",
                projectId,
                title: projectDef.title,
                icon: "code_blocks",
                technologies: [],
              },
              select: { id: true },
            });
            orderedNodes.push({
              nodeId: createdNode.id,
              isProgressionRequirement: link.isProgressionRequirement,
            });
          }
        }
      }

      for (const link of linksToCreate) {
        if (link.nodeId !== null) continue;
        const projectId = projectIdsBySlug.get(link.slug);
        const projectDef = defaultProjects.find((p) => p.slug === link.slug);
        if (!projectId || !projectDef) continue;
        const createdNode = await tx.learningNode.create({
          data: {
            roleId: path.roleId,
            nodeType: "PROJECT",
            projectId,
            title: projectDef.title,
            icon: "code_blocks",
            technologies: [],
          },
          select: { id: true },
        });
        orderedNodes.push({
          nodeId: createdNode.id,
          isProgressionRequirement: link.isProgressionRequirement,
        });
      }

      await tx.pathNode.deleteMany({ where: { pathId: path.id } });
      await tx.pathNode.createMany({
        data: orderedNodes.map((item, index) => ({
          pathId: path.id,
          nodeId: item.nodeId,
          order: index + 1,
          isProgressionRequirement: item.isProgressionRequirement,
        })),
      });
    });

    console.log(`Inserted default FS-0/FS-1 & pilot project nodes into path "${path.title}".`);
  }
}

if (require.main === module) {
  main()
    .catch((error) => {
      console.error("Project seed failed:", error);
      process.exitCode = 1;
    })
    .finally(async () => {
      await prisma.$disconnect();
    });
}
