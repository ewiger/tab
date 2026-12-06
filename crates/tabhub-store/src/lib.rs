//! TabHub's store: profiles, organisations, projects and their tabs, kept in
//! Supabase's PostgreSQL.
//!
//! The `tabhub` server is the only client of the database. Every method that
//! reads or writes on a person's behalf takes that person and checks their
//! memberships itself; row-level security in the schema is a second line, not
//! the first. The schema is `supabase/migrations/`, at the repository root.

#![forbid(unsafe_code)]

mod model;

pub use model::{
    InvalidName, InvalidSlug, Name, OrgRole, Organization, PersonId, Profile, Project, Slug,
};

use std::time::Duration;

use sqlx::Row;
use sqlx::postgres::{PgPool, PgPoolOptions, PgRow};

/// How long a request waits for a database connection before it fails.
pub const ACQUIRE_TIMEOUT: Duration = Duration::from_secs(5);

/// The most items one page of a listing holds.
pub const PAGE_LIMIT: i64 = 100;

/// What the store can fail with.
#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("not found")]
    NotFound,
    #[error("not allowed")]
    Forbidden,
    #[error("{0} is already taken")]
    Taken(String),
    #[error("database: {0}")]
    Database(#[from] sqlx::Error),
    #[error("the database holds a value the store cannot read: {0}")]
    Corrupt(String),
}

/// One page of a listing, and where the next one starts.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct Page<T> {
    pub items: Vec<T>,
    /// The offset of the next page, or `None` on the last one.
    pub next: Option<i64>,
}

/// The connection to TabHub's database.
#[derive(Debug, Clone)]
pub struct Store {
    pool: PgPool,
}

impl Store {
    /// Connects to the database at `url`, a `postgres://` URL.
    pub async fn connect(url: &str) -> Result<Self, Error> {
        let pool = PgPoolOptions::new()
            .max_connections(10)
            .acquire_timeout(ACQUIRE_TIMEOUT)
            .connect(url)
            .await?;
        Ok(Self { pool })
    }

    /// A store whose pool connects on first use, so that a server can start
    /// before the database answers.
    pub fn connect_lazy(url: &str) -> Result<Self, Error> {
        let pool = PgPoolOptions::new()
            .max_connections(10)
            .acquire_timeout(ACQUIRE_TIMEOUT)
            .connect_lazy(url)?;
        Ok(Self { pool })
    }

    /// The profile of a signed-in person. Supabase creates it at their first
    /// sign-in, so a valid person without one is not found.
    pub async fn profile(&self, person: PersonId) -> Result<Profile, Error> {
        let row = sqlx::query("select id, name from public.profiles where id = $1")
            .bind(person.uuid())
            .fetch_optional(&self.pool)
            .await?
            .ok_or(Error::NotFound)?;
        Ok(Profile {
            id: PersonId::new(row.try_get("id")?),
            name: row.try_get("name")?,
        })
    }

    /// The organisations a person belongs to, by slug, from `offset`.
    pub async fn organizations(
        &self,
        person: PersonId,
        offset: i64,
    ) -> Result<Page<Organization>, Error> {
        let rows = sqlx::query(
            "select o.slug::text as slug, o.name, m.role::text as role
             from public.organizations o
             join public.organization_members m on m.organization_id = o.id
             where m.profile_id = $1
             order by o.slug
             limit $2 offset $3",
        )
        .bind(person.uuid())
        .bind(PAGE_LIMIT + 1)
        .bind(offset.max(0))
        .fetch_all(&self.pool)
        .await?;
        let items = rows
            .iter()
            .map(organization_from_row)
            .collect::<Result<Vec<_>, _>>()?;
        Ok(page(items, offset))
    }

    /// Creates an organisation, with `person` as its owner.
    pub async fn create_organization(
        &self,
        person: PersonId,
        slug: &Slug,
        name: &Name,
    ) -> Result<Organization, Error> {
        let mut tx = self.pool.begin().await?;
        let id: uuid::Uuid = sqlx::query_scalar(
            "insert into public.organizations (slug, name) values ($1, $2) returning id",
        )
        .bind(slug.as_str())
        .bind(name.as_str())
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| taken(e, slug))?;
        sqlx::query(
            "insert into public.organization_members (organization_id, profile_id, role)
             values ($1, $2, 'owner')",
        )
        .bind(id)
        .bind(person.uuid())
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(Organization {
            slug: slug.clone(),
            name: name.as_str().to_owned(),
            role: OrgRole::Owner,
        })
    }

    /// The projects of every organisation a person belongs to, ordered by
    /// organisation and then by project, from `offset`.
    pub async fn projects(&self, person: PersonId, offset: i64) -> Result<Page<Project>, Error> {
        let rows = sqlx::query(
            "select o.slug::text as organization, p.slug::text as slug, p.name,
                    p.git_remote, p.vault_path
             from public.projects p
             join public.organizations o on o.id = p.organization_id
             join public.organization_members m on m.organization_id = o.id
             where m.profile_id = $1
             order by o.slug, p.slug
             limit $2 offset $3",
        )
        .bind(person.uuid())
        .bind(PAGE_LIMIT + 1)
        .bind(offset.max(0))
        .fetch_all(&self.pool)
        .await?;
        let items = rows
            .iter()
            .map(project_from_row)
            .collect::<Result<Vec<_>, _>>()?;
        Ok(page(items, offset))
    }

    /// Creates a project in an organisation, with `person` maintaining it.
    /// Only the organisation's owners and admins may; to anyone outside it,
    /// the organisation does not exist.
    pub async fn create_project(
        &self,
        person: PersonId,
        organization: &Slug,
        slug: &Slug,
        name: &Name,
        git_remote: Option<&str>,
    ) -> Result<Project, Error> {
        let mut tx = self.pool.begin().await?;
        let membership = sqlx::query(
            "select o.id, m.role::text as role
             from public.organizations o
             left join public.organization_members m
               on m.organization_id = o.id and m.profile_id = $2
             where o.slug = $1",
        )
        .bind(organization.as_str())
        .bind(person.uuid())
        .fetch_optional(&mut *tx)
        .await?
        .ok_or(Error::NotFound)?;
        let org_id: uuid::Uuid = membership.try_get("id")?;
        let role: Option<String> = membership.try_get("role")?;
        let Some(role) = role else {
            return Err(Error::NotFound);
        };
        match OrgRole::parse(&role) {
            Some(OrgRole::Owner | OrgRole::Admin) => {}
            Some(OrgRole::Member) => return Err(Error::Forbidden),
            None => return Err(Error::Corrupt(format!("organisation role {role}"))),
        }
        let project_id: uuid::Uuid = sqlx::query_scalar(
            "insert into public.projects (organization_id, slug, name, git_remote)
             values ($1, $2, $3, $4) returning id",
        )
        .bind(org_id)
        .bind(slug.as_str())
        .bind(name.as_str())
        .bind(git_remote)
        .fetch_one(&mut *tx)
        .await
        .map_err(|e| taken(e, slug))?;
        sqlx::query(
            "insert into public.tab_members (project_id, kind, profile_id, role)
             values ($1, 'person', $2, 'maintainer')",
        )
        .bind(project_id)
        .bind(person.uuid())
        .execute(&mut *tx)
        .await?;
        tx.commit().await?;
        Ok(Project {
            organization: organization.clone(),
            slug: slug.clone(),
            name: name.as_str().to_owned(),
            git_remote: git_remote.map(str::to_owned),
            vault_path: ".".to_owned(),
        })
    }
}

/// Cuts a listing fetched with one row more than a page down to a page, and
/// says whether more follow.
fn page<T>(mut items: Vec<T>, offset: i64) -> Page<T> {
    let limit = usize::try_from(PAGE_LIMIT).unwrap_or(usize::MAX);
    let next = if items.len() > limit {
        items.truncate(limit);
        Some(offset.max(0) + PAGE_LIMIT)
    } else {
        None
    };
    Page { items, next }
}

/// A unique violation on insert means the slug is taken.
fn taken(e: sqlx::Error, slug: &Slug) -> Error {
    match &e {
        sqlx::Error::Database(db) if db.is_unique_violation() => {
            Error::Taken(slug.as_str().to_owned())
        }
        _ => Error::Database(e),
    }
}

fn slug_from(row: &PgRow, column: &str) -> Result<Slug, Error> {
    let raw: String = row.try_get(column)?;
    Slug::parse(&raw).map_err(|e| Error::Corrupt(e.to_string()))
}

fn organization_from_row(row: &PgRow) -> Result<Organization, Error> {
    let role: String = row.try_get("role")?;
    let role =
        OrgRole::parse(&role).ok_or_else(|| Error::Corrupt(format!("organisation role {role}")))?;
    Ok(Organization {
        slug: slug_from(row, "slug")?,
        name: row.try_get("name")?,
        role,
    })
}

fn project_from_row(row: &PgRow) -> Result<Project, Error> {
    Ok(Project {
        organization: slug_from(row, "organization")?,
        slug: slug_from(row, "slug")?,
        name: row.try_get("name")?,
        git_remote: row.try_get("git_remote")?,
        vault_path: row.try_get("vault_path")?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_short_listing_has_no_next_page() {
        let p = page(vec![1, 2, 3], 0);
        assert_eq!(p.items, vec![1, 2, 3]);
        assert_eq!(p.next, None);
    }

    #[test]
    fn a_full_listing_points_at_the_next_page() {
        let items: Vec<i64> = (0..=PAGE_LIMIT).collect();
        let p = page(items, 200);
        assert_eq!(p.items.len(), 100);
        assert_eq!(p.next, Some(300));
    }
}
