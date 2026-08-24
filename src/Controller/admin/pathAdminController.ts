import "dotenv/config";
import { Request, Response } from 'express';
import { PrismaClient, Prisma } from '../../generated/prisma/client';
import { PrismaPg } from "@prisma/adapter-pg";


const connectionString = process.env.DATABASE_URL;

const prisma = new PrismaClient({
  adapter: new PrismaPg({
    connectionString,
  }),
});

// GET /api/admin/paths - Get all paths
export const getAllPaths = async (req: Request, res: Response) => {
  try {
    const paths = await prisma.path.findMany({
      select: {
        id: true,
        title: true,
        description: true,
        complexity: true,
        salary: true,
        employers: true,
        roleId: true,
        technologiesJson: true,
        createdAt: true,
        updatedAt: true,
        role: true,
      },
    });
    res.json(paths);
  } catch (error) {
    console.error("Error fetching paths:", error);
    res.status(500).json({ message: 'Error fetching paths' });
  }
}; 

// GET /api/admin/paths/:id - Get a single path by ID
export const getPathById = async (req: Request, res: Response) => {
  const { id } = req.params;
  try {
    if (typeof id !== 'string') {
      return res.status(400).json({ message: 'Invalid path ID.' });
    }
    const path = await prisma.path.findUnique({
      where: { id },
      select: {
        id: true,
        title: true,
        description: true,
        complexity: true,
        salary: true,
        employers: true,
        roleId: true,
        technologiesJson: true,
        createdAt: true,
        updatedAt: true,
        role: true,
      },
    });
    if (!path) {
      return res.status(404).json({ message: `Path with ID ${id} not found.` });
    }
    res.json(path);
  } catch (error) {
    console.error(`Error fetching path ${id}:`, error);
    res.status(500).json({ message: `Error fetching path ${id}` });
  }
};

// GET /api/admin/paths/title/:title - Get a single path by title
export const getPathByTitle = async (req: Request, res: Response) => {
  const { title } = req.params;
  try {
    if (!title) {
      return res.status(400).json({ message: 'Path title must be provided.' });
    }
    // Ensure title is a string, as req.params can sometimes be an array.
    if (Array.isArray(title)) {
      return res.status(400).json({ message: 'Invalid path title format.' });
    }
    const path = await prisma.path.findFirst({
      where: { title: decodeURIComponent(title) },
    });
    if (!path) {
      return res.status(404).json({ message: `Path with title "${title}" not found.` });
    }
    res.json(path);
  } catch (error) {
    console.error(`Error fetching path by title ${title}:`, error);
    res.status(500).json({ message: `Error fetching path by title ${title}` });
  }
};

// POST /api/admin/paths - Create a new path
export const createPath = async (req: Request, res: Response) => {
  const { title, description, complexity, salary, employers, roleId, technologiesJson} = req.body;

  if (!title || !description || !complexity || !salary || !roleId || !technologiesJson) {
    return res.status(400).json({ message: 'All required fields must be provided.' });
  }

  if (technologiesJson === null) {
    return res.status(400).json({ message: 'Invalid JSON format for technologies.' });
  }

  try {
    const newPath = await prisma.path.create({
      data: { title, description, complexity, salary, employers, roleId, technologiesJson },
    });
    res.status(201).json(newPath);
  } catch (error: any) {
    console.error("Error creating path:", error);
    if (error.code === 'P2002') { // Unique constraint violation
      return res.status(409).json({ message: `A path with the title "${title}" already exists for this role.` });
    }
    res.status(500).json({ message: 'Error creating path' });
  }
};

// PUT /api/admin/paths/:id - Update a path
export const updatePath = async (req: Request, res: Response) => {
  const { id } = req.params;
  const { title, description, complexity, salary, employers, roleId, technologiesJson } = req.body;

  if (typeof id !== 'string') {
    return res.status(400).json({ message: 'Invalid path ID.' });
  }

  if (technologiesJson === null) { // Only validate if provided
    return res.status(400).json({ message: 'Invalid JSON format for technologies.' });
  }

  try {
    const updatedPath = await prisma.path.update({
      where: { id },
      data: { title, description, complexity, salary, employers, roleId, technologiesJson },
    });
    res.json(updatedPath);
  } catch (error: any) {
    console.error(`Error updating path ${id}:`, error);
    if (error.code === 'P2025') { // Record to update not found
      return res.status(404).json({ message: `Path with ID ${id} not found.` });
    }
    if (error.code === 'P2002') { // Unique constraint violation
      return res.status(409).json({ message: `A path with the title "${title}" already exists for this role.` });
    }
    res.status(500).json({ message: 'Error updating path' });
  }
};

// DELETE /api/admin/paths/:id - Delete a path
export const deletePath = async (req: Request, res: Response) => {
  const { id } = req.params;

  if (typeof id !== 'string') {
    return res.status(400).json({ message: 'Invalid path ID.' });
  }

  try {
    await prisma.path.delete({ where: { id } });
    res.status(204).send(); // No Content
  } catch (error) {
    console.error(`Error deleting path ${id}:`, error);
    res.status(500).json({ message: `Error deleting path ${id}` });
  }
};
