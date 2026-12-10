import { queries } from '../../../nodes/Speckle/graphql/queries';

describe('Speckle GraphQL Queries', () => {
	it('should request issue fields (comments are backed by Speckle Issues)', () => {
		expect(queries.projectComments).toContain('issues(input: { limit: $limit })');
		expect(queries.projectComments).toContain('items {');
		expect(queries.projectComments).toContain('description { doc }');
		expect(queries.projectComments).toContain('rawDescription');
		expect(queries.projectComments).toContain('replies {');
	});
});
