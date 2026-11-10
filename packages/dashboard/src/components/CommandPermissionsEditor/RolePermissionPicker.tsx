import type { PermissionRole } from '@bbc-bot/api/src/commandPermissions';

export function RolePermissionPicker({ roles, allRoles, open, padded, onToggle, onSelect, onRemove }: {
  roles: PermissionRole[];
  allRoles: PermissionRole[];
  open: boolean;
  padded: boolean;
  onToggle: () => void;
  onSelect: (role: PermissionRole) => void;
  onRemove: (id: string) => void;
}) {
  const selectedIds = roles.map(role => role.id);
  return (
    <div className={`${padded ? 'p-2 ' : ''}max-w-[320px] flex gap-4 flex-wrap bg-black rounded-lg`}>
      {roles.filter(role => role.name !== '@everyone').map(role => (
        <div key={role.id}
          style={{ backgroundColor: role.color.toString(16) === '0' ? 'gray' : `#${role.color.toString(16)}` }}
          className="flex rounded-lg px-2 py-1 text-white items-center">
          <div>{`@${role.name}`}</div>
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none"
            xmlns="http://www.w3.org/2000/svg" className="cursor-pointer ml-1"
            onClick={() => onRemove(role.id)}>
            <path d="M7.757 7.757l8.486 8.486m0-8.486l-8.486 8.486"
              stroke="#9B9D9F" strokeWidth="1.5" strokeLinecap="round" />
          </svg>
        </div>
      ))}
      <div className="relative">
        <div className={`p-2 text-white hover:cursor-pointer ${open ? 'text-blue-700' : ''}`} onClick={onToggle}>+</div>
        {open ? (
          <div className="absolute z-10 left-0 bg-white p-2 border border-blue-900">
            <div className="flex flex-col gap-2 w-44 max-h-96 overflow-auto">
              {allRoles.filter(role => !selectedIds.includes(role.id) && role.name !== '@everyone').map(role => (
                <div onClick={() => onSelect(role)} className="hover:bg-slate-700 hover:cursor-pointer" key={role.id}>
                  {role.name}
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
