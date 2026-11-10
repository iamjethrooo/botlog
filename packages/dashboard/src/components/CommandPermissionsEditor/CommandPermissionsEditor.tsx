import { useState } from 'react';
import { toast } from 'react-toastify';
import {
  decodeRolePermissions, removePermissionRole, selectPermissionRole, serializeRolePermissions
} from '@bbc-bot/api/src/commandPermissions';
import type { PermissionMode, PermissionRole, PermissionRule } from '@bbc-bot/api/src/commandPermissions';
import { trpc } from '../../utils/trpc';
import { RolePermissionPicker } from './RolePermissionPicker';

export default function CommandPermissionsEditor({ guildId, commandId, roles, permissions }: {
  guildId: string;
  commandId: string;
  roles: PermissionRole[];
  permissions: PermissionRule[];
}) {
  // Intentionally initialize once per mount. Refresh/cached navigation retains the
  // current draft, as before BBC-30; see the documented stale-navigation limitation.
  const [draft, setDraft] = useState(() => decodeRolePermissions(roles, permissions));
  const [openAllowModal, setOpenAllowModal] = useState(false);
  const [openDenyModal, setOpenDenyModal] = useState(false);
  const { mutate, isLoading } = trpc.command.editCommandPermissions.useMutation();
  const utils = trpc.useContext();

  function handleSave() {
    mutate({ guildId, commandId, ...serializeRolePermissions(draft) }, {
      onSuccess: () => {
        utils.command.getCommandAndGuildChannels.invalidate();
        toast.success('Permissions updated!');
      },
      onError: error => toast.error(error.message)
    });
  }

  return (
    <div className="bg-gray-900 p-5 rounded-lg">
      <div className="flex justify-between">
        <h1 className="text-slate-300 font-bold text-xl">Permissions</h1>
        <button disabled={isLoading} onClick={handleSave}
          className="bg-green-600 text-white rounded-lg px-3 py-1 hover:bg-green-500">Save</button>
      </div>
      <div className="mt-10 flex flex-col gap-4">
        <h2 className="font-bold text-slate-300">Role permissions</h2>
        {(['allow', 'deny'] as const).map(mode => {
          const exceptionMode: PermissionMode = mode === 'allow' ? 'deny' : 'allow';
          const open = exceptionMode === 'allow' ? openAllowModal : openDenyModal;
          const setOpen = exceptionMode === 'allow' ? setOpenAllowModal : setOpenDenyModal;
          return (
            <div className="w-fit" key={mode}>
              <div className="flex gap-2">
                <input type="radio" checked={draft.mode === mode} value={mode} name="role"
                  onChange={() => setDraft(state => ({ ...state, mode }))} />
                <h1>{mode === 'allow' ? 'Allow for everyone except' : 'Deny for everyone except'}</h1>
              </div>
              {draft.mode === mode ? (
                <RolePermissionPicker roles={exceptionMode === 'allow' ? draft.allowedRoles : draft.deniedRoles}
                  allRoles={roles} padded={mode === 'deny'} open={open}
                  onToggle={() => setOpen(state => !state)}
                  onRemove={id => setDraft(state => removePermissionRole(state, exceptionMode, id))}
                  onSelect={role => {
                    setDraft(state => selectPermissionRole(state, exceptionMode, role));
                    setOpen(false);
                  }} />
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
