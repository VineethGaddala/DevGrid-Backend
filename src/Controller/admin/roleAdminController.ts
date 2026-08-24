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

// GET /api/admin/roles - Get all roles
export const getAllRoles = async (req: Request, res: Response) => {
  try {
    const roles = await prisma.role.findMany({
      select: {
        id: true,
        title: true,
        description: true,
        techStack: true,
        availability: true,
        imageUrl: true,
        createdAt: true,
        updatedAt: true,
        paths: true,
      },
    });
    res.json(roles);
  } catch (error) {
    console.error("Error fetching roles:", error);
    res.status(500).json({ message: 'Error fetching roles' });
  }
};

// GET /api/admin/roles/:id - Get a single role by ID
export const getRoleById = async (req: Request, res: Response) => {
  const { id } = req.params;
  try {
    if (typeof id !== 'string') {
      return res.status(400).json({ message: 'Invalid role ID.' });
    }
    const role = await prisma.role.findUnique({ where: { id } });
    if (!role) {
      return res.status(404).json({ message: `Role with ID ${id} not found.` });
    }
    res.json(role);
  } catch (error) {
    res.status(500).json({ message: `Error fetching role ${id}` });
  }
};

// POST /api/admin/roles - Create a new role
export const createRole = async (req: Request, res: Response) => {
  console.log("Entered the controller")
  const { title, description, imageUrl, techStack, availability } = req.body;
  try {
    const newRole = await prisma.role.create({
      data: { title, description, imageUrl, techStack, availability },
    });
    res.status(201).json(newRole);
  } catch (error: any) {
    console.error("Error creating role:", error);
    if (error.code === 'P2002') { // Unique constraint violation
      return res.status(409).json({ message: `A role with the title "${title}" already exists.` });
    }
    res.status(500).json({ message: 'Error creating role' });
  }
};

// PUT /api/admin/roles/:id - Update a role
export const updateRole = async (req: Request, res: Response) => {
  // Logic to update a role will go here
  const { id } = req.params;
  const { title, description, imageUrl, techStack, availability } = req.body;
  try {
    if (typeof id !== 'string') {
      return res.status(400).json({ message: 'Invalid role ID.' });
    }
    const updatedRole = await prisma.role.update({
      where: { id },
      data: { title, description, imageUrl, techStack, availability },
    });
    res.json(updatedRole);
  } catch (error: any) {
    console.error(`Error updating role ${id}:`, error);
    if (error.code === 'P2025') { // Record to update not found
      return res.status(404).json({ message: `Role with ID ${id} not found.` });
    }
    if (error.code === 'P2002') { // Unique constraint violation
      return res.status(409).json({ message: `A role with the title "${title}" already exists.` });
    }
    res.status(500).json({ message: 'Error updating role' });
  }
};

// DELETE /api/admin/roles/:id - Delete a role
export const deleteRole = async (req: Request, res: Response) => {
  const { id } = req.params;

  if (typeof id !== 'string') {
    return res.status(400).json({ message: 'Invalid role ID.' });
  }

  try {
    await prisma.role.delete({ where: { id } });
    res.status(204).send(); // No Content
  } catch (error) {
    res.status(500).json({ message: `Error deleting role ${id}` });
  }
};
