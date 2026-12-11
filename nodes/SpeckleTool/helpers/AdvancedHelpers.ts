export class AdvancedHelpers {
    getDataModelExplanation() {
        return {
            hierarchy: {
                description: 'Speckle uses a 4-level hierarchical structure for organizing 3D data',
                levels: [
                    {
                        level: 1,
                        name: 'Workspace',
                        description: 'Top-level organization (like company/department)',
                        contains: 'Multiple Projects',
                    },
                    {
                        level: 2,
                        name: 'Project',
                        description: 'Container for a design project (formerly Stream)',
                        contains: 'Multiple Models',
                        example: 'Building A - Office Tower',
                    },
                    {
                        level: 3,
                        name: 'Model',
                        description: 'Design variant or discipline (formerly Branch)',
                        contains: 'Multiple Versions',
                        example: 'Architecture/Floor 1',
                        note: "Use '/' in names to create folder structure",
                    },
                    {
                        level: 4,
                        name: 'Version',
                        description: 'Snapshot in time (formerly Commit)',
                        contains: 'One root Object + children',
                        example: 'Updated ceiling heights',
                    },
                    {
                        level: 5,
                        name: 'Object',
                        description: 'Actual 3D geometry and BIM data',
                        warning: 'Can be HUGE (MB+) - always get metadata first!',
                    },
                ],
                dataFlow: 'Workspace → Project → Model → Version → Object',
                bestPractices: [
                    'Always start from Project level',
                    'List Models to understand structure',
                    'Get Version metadata first (NOT full objects)',
                    'Only load Object metadata when needed',
                    'Never load full geometry unless necessary',
                ],
            },
        };
    }
}
